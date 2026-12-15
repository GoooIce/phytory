import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Readable } from 'node:stream'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { createWorkItem, initPhytoryWorkspace } from './phytory-store.mjs'
import { createWorkspaceReportsHandler, registerWorkspaceReports } from './workspace-reports.mjs'

const execFileAsync = promisify(execFile)
const pythonQueryScriptPath = fileURLToPath(new URL('./workspace-reports.py', import.meta.url))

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

test('workspace reports routes enforce Host/Origin/method security fence', async () => {
  const handler = createWorkspaceReportsHandler(makeCtx())

  const badHost = await callHandler(handler, mockReq('GET', '/thoughtdag/api/workbench/reports/list', null, { host: 'evil.example' }))
  assert.equal(badHost.status, 403)

  const crossSite = await callHandler(handler, mockReq('GET', '/thoughtdag/api/workbench/reports/list', null, { 'sec-fetch-site': 'cross-site' }))
  assert.equal(crossSite.status, 403)

  const noOriginPost = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/query', { reportId: 'x' }, { origin: undefined }))
  assert.equal(noOriginPost.status, 403)

  const badMethod = await callHandler(
    handler,
    mockReq('DELETE', '/thoughtdag/api/workbench/reports/list', null, { origin: 'http://127.0.0.1:3080' }),
  )
  assert.equal(badMethod.status, 405)
})

test('SQLite save-preset, read-only parameterized query, 500-row cap, caching, and file fingerprint staleness', async (t) => {
  const wsDir = await mkdtemp(join(tmpdir(), 'phytory-reports-sqlite-'))
  t.after(() => rm(wsDir, { recursive: true, force: true }))

  await mkdir(join(wsDir, 'data'), { recursive: true })
  const dbPath = join(wsDir, 'data', 'metrics.sqlite')
  const db = new DatabaseSync(dbPath)
  db.exec('CREATE TABLE metrics (id INTEGER PRIMARY KEY, grp TEXT, score REAL, active INTEGER)')
  const insert = db.prepare('INSERT INTO metrics (id, grp, score, active) VALUES (?, ?, ?, ?)')
  for (let i = 1; i <= 550; i += 1) {
    insert.run(i, i % 2 === 0 ? 'treated' : 'control', i * 0.5, i <= 520 ? 1 : 0)
  }
  db.close()

  const ctx = makeCtx({ workspaces: { ws1: { id: 'ws1', path: wsDir } } })
  const handler = createWorkspaceReportsHandler(ctx)

  // Reject save-preset without explicit confirmed: true, with traversal slug, or with mutating SQL
  const unconfirmed = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/save-preset', {
    workspaceId: 'ws1',
    slug: 'metrics-summary',
    confirmed: false,
    preset: { title: 'Test', sourcePath: 'data/metrics.sqlite', sql: 'SELECT * FROM metrics' },
  }))
  assert.equal(unconfirmed.status, 400)

  const badSlug = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/save-preset', {
    workspaceId: 'ws1',
    slug: '../escape',
    confirmed: true,
    preset: { title: 'Test', sourcePath: 'data/metrics.sqlite', sql: 'SELECT * FROM metrics' },
  }))
  assert.equal(badSlug.status, 400)

  const badSql = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/save-preset', {
    workspaceId: 'ws1',
    slug: 'evil-write',
    confirmed: true,
    preset: { title: 'Bad', sourcePath: 'data/metrics.sqlite', sql: 'DELETE FROM metrics' },
  }))
  assert.equal(badSql.status, 400)

  // Save valid parameterized preset + chart mapping
  const saved = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/save-preset', {
    workspaceId: 'ws1',
    slug: 'group-scores',
    confirmed: true,
    preset: {
      title: '分组得分统计',
      sourcePath: 'data/metrics.sqlite',
      sql: 'SELECT id, grp, score FROM metrics WHERE grp = :grp AND score >= :min_score AND active = :only_active ORDER BY id',
      filters: [
        { key: 'grp', label: '分组', type: 'select', options: ['control', 'treated'], defaultValue: 'treated' },
        { key: 'min_score', label: '最低分', type: 'number', min: 0, defaultValue: 200 },
        { key: 'only_active', label: '仅有效', type: 'boolean', defaultValue: true },
      ],
      maxRows: 50,
      view: 'table_and_chart',
      chart: { chartType: 'Bar Chart', encodings: { x: 'id', y: 'score' } },
    },
  }))
  assert.equal(saved.status, 201)
  assert.equal(saved.json.relativePath, '.phytory/reports/group-scores.json')

  // Save a second preset returning > 500 rows to verify hard 500-row cap
  const savedAll = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/save-preset', {
    workspaceId: 'ws1',
    slug: 'all-metrics',
    confirmed: true,
    preset: {
      title: '全量记录',
      sourcePath: 'data/metrics.sqlite',
      sql: 'SELECT id, grp, score FROM metrics ORDER BY id',
      maxRows: 500,
    },
  }))
  assert.equal(savedAll.status, 201)

  // Reject unknown/invalid filter values on /query
  const badFilter = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/query', {
    workspaceId: 'ws1',
    reportId: 'group-scores',
    filters: { grp: 'invalid_group' },
  }))
  assert.equal(badFilter.status, 400)

  // Query parameterized SQLite preset
  const q1 = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/query', {
    workspaceId: 'ws1',
    reportId: 'group-scores',
    filters: { grp: 'treated', min_score: 250, only_active: true },
  }))
  assert.equal(q1.status, 200)
  assert.equal(q1.json.ok, true)
  assert.equal(q1.json.cached, false)
  assert.equal(q1.json.stale, false)
  assert.equal(q1.json.table.rows.length, 11) // even ids 500..520 inclusive => 11 rows
  assert.equal(q1.json.chart.schema_version, 'analysis-chart/1')
  assert.equal(q1.json.chart.flint_spec.data.values.length, 11)

  // Second identical query hits cache
  const q1Cached = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/query', {
    workspaceId: 'ws1',
    reportId: 'group-scores',
    filters: { grp: 'treated', min_score: 250, only_active: true },
  }))
  assert.equal(q1Cached.status, 200)
  assert.equal(q1Cached.json.cached, true)

  // Hard 500-row cap verification
  const qAll = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/query', {
    workspaceId: 'ws1',
    reportId: 'all-metrics',
  }))
  assert.equal(qAll.status, 200)
  assert.equal(qAll.json.table.rows.length, 500)
  assert.equal(qAll.json.table.truncated, true)

  // List before file change: stale === false
  const listFresh = await callHandler(handler, mockReq('GET', '/thoughtdag/api/workbench/reports/list?workspaceId=ws1'))
  assert.equal(listFresh.status, 200)
  const cardFresh = listFresh.json.cards.find((c) => c.id === 'group-scores')
  assert.ok(cardFresh)
  assert.equal(cardFresh.stale, false)

  // Mutate underlying SQLite file and bump mtime -> /list reports stale: true without auto-rerunning
  const dbWrite = new DatabaseSync(dbPath)
  dbWrite.prepare('INSERT INTO metrics (id, grp, score, active) VALUES (?, ?, ?, ?)').run(552, 'treated', 276, 1)
  dbWrite.close()
  const future = new Date(Date.now() + 5000)
  await utimes(dbPath, future, future)

  const listStale = await callHandler(handler, mockReq('GET', '/thoughtdag/api/workbench/reports/list?workspaceId=ws1'))
  const cardStale = listStale.json.cards.find((c) => c.id === 'group-scores')
  assert.equal(cardStale.stale, true)

  // Re-running /query recomputes with new row and clears staleness
  const qRefreshed = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/query', {
    workspaceId: 'ws1',
    reportId: 'group-scores',
    filters: { grp: 'treated', min_score: 250, only_active: true },
  }))
  assert.equal(qRefreshed.status, 200)
  assert.equal(qRefreshed.json.cached, false)
  assert.equal(qRefreshed.json.table.rows.length, 12)
})

test('CSV read-only parameterized query via sanitized Python helper and defense-in-depth SQL blocking', async (t) => {
  const wsDir = await mkdtemp(join(tmpdir(), 'phytory-reports-csv-'))
  t.after(() => rm(wsDir, { recursive: true, force: true }))

  await mkdir(join(wsDir, 'data'), { recursive: true })
  await mkdir(join(wsDir, '.phytory', 'reports'), { recursive: true })
  await writeFile(
    join(wsDir, 'data', 'cohort.csv'),
    'sample,cohort,value\nS1,A,12.5\nS2,B,20.0\nS3,A,31.2\n',
    'utf8',
  )
  await writeFile(
    join(wsDir, '.phytory', 'reports', 'csv-cohort.json'),
    JSON.stringify({
      id: 'csv-cohort',
      title: 'CSV 队列筛选',
      sourcePath: 'data/cohort.csv',
      sql: 'SELECT sample, cohort, value FROM data WHERE cohort = :cohort AND value >= :min_val ORDER BY sample',
      filters: [
        { key: 'cohort', label: '队列', type: 'select', options: ['A', 'B'], defaultValue: 'A' },
        { key: 'min_val', label: '下限', type: 'number', defaultValue: 15 },
      ],
      maxRows: 100,
    }),
    'utf8',
  )

  const ctx = makeCtx({ workspaces: { wsCsv: { id: 'wsCsv', path: wsDir } } })
  const handler = createWorkspaceReportsHandler(ctx)

  const res = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/query', {
    workspaceId: 'wsCsv',
    reportId: 'csv-cohort',
    filters: { cohort: 'A', min_val: 15 },
  }))
  assert.equal(res.status, 200)
  assert.equal(res.json.ok, true)
  assert.equal(res.json.table.rows.length, 1)
  assert.equal(res.json.table.rows[0].sample, 'S3')

  // Defense-in-depth: workspace-reports.py itself rejects mutating SQL if invoked directly
  const repoVenvPy = fileURLToPath(new URL('../../.venv/bin/python', import.meta.url))
  const pyBin = process.env.PHYTORY_PYTHON_BIN || (existsSync(repoVenvPy) ? repoVenvPy : 'python3')
  await assert.rejects(() => execFileAsync(
    pyBin,
    ['-E', '-s', pythonQueryScriptPath, '--engine', 'csv', '--path', join(wsDir, 'data', 'cohort.csv'), '--sql', 'DROP TABLE data'],
    { shell: false, timeout: 10_000 },
  ))

  // Real DuckDB + Parquet read-only parameterized query via workspace-reports.py
  const duckDbPath = join(wsDir, 'data', 'study.duckdb')
  const parquetPath = join(wsDir, 'data', 'study.parquet')
  await execFileAsync(
    pyBin,
    [
      '-E', '-s', '-c',
      `import duckdb; con = duckdb.connect(${JSON.stringify(duckDbPath)}); `
      + "con.execute('CREATE TABLE obs (id INT, grp VARCHAR, val DOUBLE)'); "
      + "con.execute(\"INSERT INTO obs VALUES (1, 'A', 10.5), (2, 'B', 25.0), (3, 'A', 30.0)\"); "
      + `con.execute("COPY obs TO '${parquetPath.replaceAll("'", "''")}' (FORMAT PARQUET)"); con.close()`,
    ],
    { shell: false, timeout: 10_000 },
  )
  await writeFile(
    join(wsDir, '.phytory', 'reports', 'duck-obs.json'),
    JSON.stringify({
      id: 'duck-obs',
      title: 'DuckDB 观测表',
      sourcePath: 'data/study.duckdb',
      sql: 'SELECT id, grp, val FROM obs WHERE grp = :grp ORDER BY id',
      filters: [{ key: 'grp', label: '分组', type: 'select', options: ['A', 'B'], defaultValue: 'A' }],
    }),
    'utf8',
  )
  await writeFile(
    join(wsDir, '.phytory', 'reports', 'pq-obs.json'),
    JSON.stringify({
      id: 'pq-obs',
      title: 'Parquet 观测表',
      sourcePath: 'data/study.parquet',
      sql: 'SELECT id, val FROM data WHERE val >= :min_val ORDER BY id',
      filters: [{ key: 'min_val', label: '下限', type: 'number', defaultValue: 20 }],
    }),
    'utf8',
  )

  const duckRes = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/query', {
    workspaceId: 'wsCsv',
    reportId: 'duck-obs',
    filters: { grp: 'A' },
  }))
  assert.equal(duckRes.status, 200)
  assert.equal(duckRes.json.table.rows.length, 2)

  const pqRes = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/query', {
    workspaceId: 'wsCsv',
    reportId: 'pq-obs',
    filters: { min_val: 20 },
  }))
  assert.equal(pqRes.status, 200)
  assert.equal(pqRes.json.table.rows.length, 2)
})

test('fallback db-probe, .phytory workspace progress summary, and historical session artifacts (bound & unbound)', async (t) => {
  const wsDir = await mkdtemp(join(tmpdir(), 'phytory-reports-fallback-'))
  t.after(() => rm(wsDir, { recursive: true, force: true }))

  // Create a local SQLite database with NO .phytory/reports/*.json presets
  const dbPath = join(wsDir, 'study.sqlite')
  const db = new DatabaseSync(dbPath)
  db.exec('CREATE TABLE trials (id INTEGER PRIMARY KEY, arm TEXT)')
  db.exec("INSERT INTO trials VALUES (1, 'ctrl'), (2, 'exp')")
  db.close()

  // Initialize .phytory/ and add a spec + frontier slice work item
  await initPhytoryWorkspace(wsDir)
  await createWorkItem(wsDir, {
    kind: 'spec',
    title: '工作区报表台规格',
    body: '规格说明。',
  })
  await createWorkItem(wsDir, {
    kind: 'slice',
    parentSlug: 'report-stage',
    title: '实现报表台协议契约',
    body: '完成切片 1 交付。',
  })

  const chartPayload = {
    schema_version: 'analysis-chart/1',
    id: 'hist-chart-1',
    title: '历史散点图',
    renderer: 'flint',
    flint_spec: {
      data: { values: [{ x: 1, y: 2 }] },
      chart_spec: { chartType: 'Scatter Plot', encodings: { x: 'x', y: 'y' } },
    },
    provenance: { stat_engine: 'none', script_ref: 'inline', data_sha256: 'a'.repeat(64), dataset_source: 'workspace', packages: [] },
  }
  const stageReportPayload = {
    schema_version: 'stage-action/1',
    action: 'emit_composed_report',
    read_only: true,
    report: {
      id: 'hist-composed-1',
      title: '历史组合结论卡',
      blocks: [{ id: 's1', kind: 'summary', markdown: '效应方向一致。' }],
    },
  }
  const prefixedStageReportPayload = {
    schema_version: 'stage-action/1',
    action: 'emit_composed_report',
    read_only: true,
    report: {
      id: 'artifact:hist-prefixed-1',
      title: '已带前缀组合卡',
      blocks: [{ id: 's1', kind: 'summary', markdown: '无重复前缀。' }],
    },
  }
  const mutatingStagePayload = {
    schema_version: 'stage-action/1',
    action: 'emit_composed_report',
    read_only: false,
    report: {
      id: 'mutating-bad',
      title: 'Mutating',
      blocks: [{ id: 's1', kind: 'summary', markdown: 'must be blocked' }],
    },
  }
  const badStagePayload = {
    schema_version: 'stage-action/1',
    action: 'emit_composed_report',
    read_only: true,
    report: {
      id: 'xss-bad',
      title: 'XSS',
      blocks: [{ id: 's1', kind: 'summary', markdown: '<script>alert(1)</script>' }],
    },
  }

  const ctx = makeCtx({
    workspaces: { ws1: { id: 'ws1', path: wsDir } },
    sessions: [
      {
        id: 'sess-in-ws',
        cwd: wsDir,
        updatedAt: 2000,
        events: [
          { type: 'tool/call', seq: 1, data: { callId: 'c1', name: 'emit_analysis_chart' } },
          {
            type: 'tool/result',
            seq: 2,
            data: {
              message: {
                source: { callId: 'c1' },
                content: [{ type: 'tool_result', content: [JSON.stringify(chartPayload)] }],
              },
            },
          },
          { type: 'tool_result', seq: 3, data: { name: 'emit_stage_action', output: JSON.stringify(stageReportPayload) } },
          { type: 'tool_result', seq: 4, data: { name: 'emit_stage_action', output: JSON.stringify(badStagePayload) } },
          { type: 'tool_result', seq: 5, data: { name: 'emit_stage_action', output: JSON.stringify(prefixedStageReportPayload) } },
          { type: 'tool_result', seq: 6, data: { name: 'emit_stage_action', output: JSON.stringify(mutatingStagePayload) } },
        ],
      },
      {
        id: 'sess-other-ws',
        cwd: '/tmp/other-workspace-not-ws1',
        updatedAt: 1000,
        events: [
          { type: 'tool_result', seq: 1, data: { name: 'run_statistical_chart', output: JSON.stringify({ ...chartPayload, id: 'other-chart' }) } },
        ],
      },
    ],
  })

  const handler = createWorkspaceReportsHandler(ctx)

  // Bound workspace: gets db-probe card, workspace_progress card, and ws1's 3 safe artifacts (not other-ws, not xss, not mutating)
  const listBound = await callHandler(handler, mockReq('GET', '/thoughtdag/api/workbench/reports/list?workspaceId=ws1'))
  assert.equal(listBound.status, 200)
  assert.equal(listBound.json.workspaceBound, true)
  const kinds = listBound.json.cards.map((c) => c.kind)
  assert.ok(kinds.includes('db_probe'))
  assert.ok(kinds.includes('workspace_progress'))
  const artifactIds = listBound.json.cards.filter((c) => c.kind === 'artifact').map((c) => c.id)
  assert.deepEqual(artifactIds.sort(), ['artifact:hist-chart-1', 'artifact:hist-composed-1', 'artifact:hist-prefixed-1'])

  // Unbound workspace: gracefully returns recent session artifacts across sessions
  const listUnbound = await callHandler(handler, mockReq('GET', '/thoughtdag/api/workbench/reports/list'))
  assert.equal(listUnbound.status, 200)
  assert.equal(listUnbound.json.workspaceBound, false)
  const unboundIds = listUnbound.json.cards.filter((c) => c.kind === 'artifact').map((c) => c.id)
  assert.ok(unboundIds.includes('artifact:hist-chart-1'))
  assert.ok(unboundIds.includes('artifact:other-chart'))
})

test('workspace local query rejects symlink targets escaping workspace', async (t) => {
  const wsDir = await mkdtemp(join(tmpdir(), 'phytory-reports-sym-'))
  const outsideDir = await mkdtemp(join(tmpdir(), 'phytory-reports-outside-'))
  t.after(() => rm(wsDir, { recursive: true, force: true }))
  t.after(() => rm(outsideDir, { recursive: true, force: true }))

  const secretCsv = join(outsideDir, 'secret.csv')
  await writeFile(secretCsv, 'k,v\na,1\n', 'utf8')
  await mkdir(join(wsDir, 'data'), { recursive: true })
  await mkdir(join(wsDir, '.phytory', 'reports'), { recursive: true })
  await symlink(secretCsv, join(wsDir, 'data', 'link.csv'))
  await writeFile(
    join(wsDir, '.phytory', 'reports', 'sym.json'),
    JSON.stringify({ id: 'sym', title: 'Symlink', sourcePath: 'data/link.csv', sql: 'SELECT * FROM data' }),
    'utf8',
  )

  const handler = createWorkspaceReportsHandler(makeCtx({ workspaces: { ws1: { id: 'ws1', path: wsDir } } }))
  const res = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/query', {
    workspaceId: 'ws1',
    reportId: 'sym',
  }))
  assert.equal(res.status, 403)
})

test('registerWorkspaceReports mounts prefix route on webServer', () => {
  const routes = []
  const ctx = {
    webServer: { register: (route) => { routes.push(route); return () => {} } },
    effect: (fn) => fn(),
  }
  registerWorkspaceReports(ctx, { mountPrefix: '/thoughtdag' })
  assert.equal(routes.length, 1)
  assert.deepEqual([routes[0].kind, routes[0].path], ['prefix', '/thoughtdag/api/workbench/reports'])
})

test('ADR-0020 /list loads Analysis Index, Variable Dictionary slicing, stageViews, non-blocking staleness, and never mutates raw data', async (t) => {
  const wsDir = await mkdtemp(join(tmpdir(), 'phytory-reports-v2-list-'))
  t.after(() => rm(wsDir, { recursive: true, force: true }))

  await mkdir(join(wsDir, 'raw'), { recursive: true })
  await mkdir(join(wsDir, '.phytory', 'index'), { recursive: true })
  await mkdir(join(wsDir, '.phytory', 'reports'), { recursive: true })

  const rawPath = join(wsDir, 'raw', 'visits_raw.csv')
  const rawInitial = 'subject_id,cohort,age,score\nS1,A,60,20\nS2,A,70,30\nS4,A,65,-4\n'
  await writeFile(rawPath, rawInitial, 'utf8')
  const rawSha = createHash('sha256').update(rawInitial, 'utf8').digest('hex')
  const rawStatBefore = await stat(rawPath)

  const indexDbPath = join(wsDir, '.phytory', 'index', 'cohort.sqlite')
  const db = new DatabaseSync(indexDbPath)
  db.exec('CREATE TABLE visits (subject_id TEXT, cohort TEXT, age INTEGER, score REAL)')
  db.exec("INSERT INTO visits VALUES ('S1','A',60,20.0),('S2','A',70,30.0),('S4','A',65,-4.0)")
  db.close()

  await writeFile(
    join(wsDir, '.phytory', 'reports', 'analysis-index.json'),
    JSON.stringify({
      schemaVersion: 'workspace-report-stage/2',
      id: 'cohort-idx',
      title: '队列分析索引库',
      indexPath: '.phytory/index/cohort.sqlite',
      indexFingerprint: 'cohort-build-v1',
      builtAt: '2026-12-06T00:00:00Z',
      sourceFiles: [{ path: 'raw/visits_raw.csv', sha256: rawSha }],
      tables: [{ name: 'visits', kind: 'table', rowCount: 3 }],
    }),
    'utf8',
  )

  await writeFile(
    join(wsDir, '.phytory', 'reports', 'variable-dictionary.json'),
    JSON.stringify({
      schemaVersion: 'workspace-report-stage/2',
      id: 'cohort-dict',
      title: '队列变量字典',
      defaultMissingCodes: [
        { code: -4, label: '未收集' },
        { code: 88, label: '不适用' },
        { code: 99, label: '未知' },
        { code: 8888, label: '未施测' },
        { code: 9999, label: '缺失' },
      ],
      variables: [
        { name: 'score', label: '认知总分', labelEn: 'Composite Score', group: '量表', dataType: 'number' },
        { name: 'age', label: '访视年龄', labelEn: 'Visit Age', group: '人口学', dataType: 'integer', missingCodes: [-4, 999], useDefaultMissingCodes: false },
        { name: 'cohort', label: '队列分组', labelEn: 'Cohort Arm', group: '分组', dataType: 'categorical', valueLabels: { A: '队列 A', B: '队列 B' } },
      ],
    }),
    'utf8',
  )

  await writeFile(
    join(wsDir, '.phytory', 'reports', 'stage.json'),
    JSON.stringify({
      schemaVersion: 'workspace-report-stage/2',
      defaultViewId: 'cohort-overview',
      focusEntityKey: 'subject_id',
      focusEntityLabel: '受试者',
      excludeSemanticMissingDefault: true,
      sharedFilters: [
        { key: 'cohort', label: '队列', type: 'multiselect', options: ['A', 'B'] },
        { key: 'age', label: '年龄', type: 'range', min: 18, max: 110 },
      ],
      stageViews: [
        {
          id: 'cohort-overview',
          title: '队列总览',
          kpiStrip: { reportId: 'cohort-summary', items: [{ id: 'n', label: '有效观测', field: 'valid_n' }] },
          cards: [{ reportId: 'cohort-summary', span: 'wide', order: 1 }],
        },
      ],
    }),
    'utf8',
  )

  await writeFile(
    join(wsDir, '.phytory', 'reports', 'cohort-summary.json'),
    JSON.stringify({
      schemaVersion: 'workspace-report-stage/2',
      id: 'cohort-summary',
      title: '队列评分汇总',
      span: 'wide',
      stageViewId: 'cohort-overview',
      analysisIndexId: 'cohort-idx',
      sourcePath: '.phytory/index/cohort.sqlite',
      sql: 'SELECT cohort, COUNT(score) AS valid_n, AVG(score) AS mean_score FROM visits GROUP BY cohort',
      subscribesTo: {
        sharedFilters: ['cohort', 'age'],
        focusEntity: true,
        focusEntityKey: 'subject_id',
        respectsSemanticMissing: true,
      },
    }),
    'utf8',
  )

  const handler = createWorkspaceReportsHandler(makeCtx({ workspaces: { ws2: { id: 'ws2', path: wsDir } } }))
  const listRes = await callHandler(handler, mockReq('GET', '/thoughtdag/api/workbench/reports/list?workspaceId=ws2'))
  assert.equal(listRes.status, 200)
  assert.equal(listRes.json.schemaVersion, 'workspace-report-stage/2')
  assert.equal(typeof listRes.json.analysisIndexFingerprint, 'string')
  assert.ok(listRes.json.analysisIndexFingerprint.length > 0)
  assert.equal(listRes.json.analysisIndex.id, 'cohort-idx')
  assert.equal(listRes.json.analysisIndex.stale, false)
  assert.equal(listRes.json.defaultStageViewId, 'cohort-overview')
  assert.equal(listRes.json.stageViews.length, 1)
  assert.equal(listRes.json.sharedFilters.length, 2)
  assert.equal(listRes.json.excludeSemanticMissingDefault, true)
  assert.equal(listRes.json.variableDictionary.totalVariables, 3)
  assert.equal(listRes.json.variableDictionary.defaultMissingCodes.length, 5)
  assert.equal(listRes.json.warnings.length, 0) // stage.json / analysis-index.json / variable-dictionary.json are NOT misread as presets

  // No auto db-probe when explicit presets/index exist, and raw file is untouched
  assert.equal(listRes.json.cards.some((c) => c.kind === 'db_probe'), false)
  const summaryCard = listRes.json.cards.find((c) => c.id === 'cohort-summary')
  assert.ok(summaryCard)
  assert.equal(summaryCard.span, 'wide')
  assert.equal(summaryCard.stageViewId, 'cohort-overview')
  assert.equal(summaryCard.analysisIndexId, 'cohort-idx')
  assert.equal(summaryCard.stale, false)
  const rawStatAfter = await stat(rawPath)
  assert.equal(rawStatAfter.mtimeMs, rawStatBefore.mtimeMs)
  assert.equal(await readFile(rawPath, 'utf8'), rawInitial)

  // Dictionary search & slicing via query params (including resolvedMissingCodes code & label parity)
  const slicedRes = await callHandler(
    handler,
    mockReq('GET', '/thoughtdag/api/workbench/reports/list?workspaceId=ws2&dictQuery=Score&dictLimit=1'),
  )
  assert.equal(slicedRes.status, 200)
  assert.equal(slicedRes.json.variableDictionary.variables.length, 1)
  assert.equal(slicedRes.json.variableDictionary.variables[0].name, 'score')

  const byMissingCode = await callHandler(
    handler,
    mockReq('GET', '/thoughtdag/api/workbench/reports/list?workspaceId=ws2&dictQuery=999'),
  )
  assert.equal(byMissingCode.status, 200)
  // `age` has explicit 999, `score` and `cohort` inherit default 9999 -> all 3 match substring '999'
  assert.deepEqual(byMissingCode.json.variableDictionary.variables.map((v) => v.name).sort(), ['age', 'cohort', 'score'])

  const byDefaultMissingLabel = await callHandler(
    handler,
    mockReq('GET', `/thoughtdag/api/workbench/reports/list?workspaceId=ws2&dictQuery=${encodeURIComponent('未施测')}`),
  )
  assert.equal(byDefaultMissingLabel.status, 200)
  // `age` opts out of defaults (`useDefaultMissingCodes: false`), so only `score` and `cohort` match default label `未施测` (8888)
  assert.deepEqual(byDefaultMissingLabel.json.variableDictionary.variables.map((v) => v.name).sort(), ['cohort', 'score'])

  // Mutate raw source file -> /list detects non-blocking staleness without touching index or auto-running ETL
  const indexStatBefore = await stat(indexDbPath)
  await writeFile(rawPath, `${rawInitial}S9,B,72,28\n`, 'utf8')
  const staleList = await callHandler(handler, mockReq('GET', '/thoughtdag/api/workbench/reports/list?workspaceId=ws2'))
  assert.equal(staleList.status, 200)
  assert.equal(staleList.json.analysisIndex.stale, true)
  assert.ok(staleList.json.analysisIndex.staleReasons.length > 0)
  const staleCard = staleList.json.cards.find((c) => c.id === 'cohort-summary')
  assert.equal(staleCard.stale, true)
  const indexStatAfter = await stat(indexDbPath)
  assert.equal(indexStatAfter.mtimeMs, indexStatBefore.mtimeMs)
})

test('ADR-0020 /query executes parameterized sharedFilters, focusedEntity, and semantic missing code exclusion across SQLite, DuckDB, Parquet, and CSV', async (t) => {
  const wsDir = await mkdtemp(join(tmpdir(), 'phytory-reports-v2-query-'))
  t.after(() => rm(wsDir, { recursive: true, force: true }))

  await mkdir(join(wsDir, '.phytory', 'index'), { recursive: true })
  await mkdir(join(wsDir, '.phytory', 'reports'), { recursive: true })

  // Shared dataset with valid observations + sentinel missing codes (-4, 88, 99, 8888, 9999)
  const seedRows = [
    ['S1', 'A', 60, 20.0],
    ['S2', 'A', 70, 30.0],
    ['S3', 'B', 55, 40.0],
    ['S4', 'A', 65, -4.0],
    ['S5', 'A', 62, 88.0],
    ['S6', 'A', 64, 99.0],
    ['S7', 'A', 66, 8888.0],
    ['S8', 'A', 68, 9999.0],
  ]

  // 1. SQLite index
  const sqlitePath = join(wsDir, '.phytory', 'index', 'cohort.sqlite')
  const db = new DatabaseSync(sqlitePath)
  db.exec('CREATE TABLE visits (subject_id TEXT, cohort TEXT, age INTEGER, score REAL)')
  const ins = db.prepare('INSERT INTO visits (subject_id, cohort, age, score) VALUES (?, ?, ?, ?)')
  for (const r of seedRows) ins.run(...r)
  db.close()

  // 2. CSV, DuckDB, and Parquet indexes
  const csvPath = join(wsDir, '.phytory', 'index', 'cohort.csv')
  await writeFile(
    csvPath,
    ['subject_id,cohort,age,score', ...seedRows.map((r) => r.join(','))].join('\n') + '\n',
    'utf8',
  )
  const duckPath = join(wsDir, '.phytory', 'index', 'cohort.duckdb')
  const parquetPath = join(wsDir, '.phytory', 'index', 'cohort.parquet')
  const repoVenvPy = fileURLToPath(new URL('../../.venv/bin/python', import.meta.url))
  const pyBin = process.env.PHYTORY_PYTHON_BIN || (existsSync(repoVenvPy) ? repoVenvPy : 'python3')
  await execFileAsync(
    pyBin,
    [
      '-E', '-s', '-c',
      `import duckdb; con = duckdb.connect(${JSON.stringify(duckPath)}); `
      + `con.execute("CREATE TABLE visits AS SELECT * FROM read_csv_auto('${csvPath.replaceAll("'", "''")}', header=true)"); `
      + `con.execute("COPY visits TO '${parquetPath.replaceAll("'", "''")}' (FORMAT PARQUET)"); con.close()`,
    ],
    { shell: false, timeout: 10_000 },
  )

  await writeFile(
    join(wsDir, '.phytory', 'reports', 'variable-dictionary.json'),
    JSON.stringify({
      schemaVersion: 'workspace-report-stage/2',
      id: 'cohort-dict',
      title: '变量字典',
      defaultMissingCodes: [-4, 88, 99, 8888, 9999],
      variables: [
        { name: 'score', label: '评分', dataType: 'number' },
        { name: 'age', label: '年龄', dataType: 'integer', missingCodes: [-4, 999], useDefaultMissingCodes: false },
      ],
    }),
    'utf8',
  )

  await writeFile(
    join(wsDir, '.phytory', 'reports', 'stage.json'),
    JSON.stringify({
      schemaVersion: 'workspace-report-stage/2',
      defaultViewId: 'main',
      excludeSemanticMissingDefault: true,
      sharedFilters: [
        { key: 'cohort', label: '队列', type: 'multiselect', options: ['A', 'B'] },
        { key: 'age', label: '年龄', type: 'range', min: 18, max: 100 },
      ],
      stageViews: [{ id: 'main', title: '主视图' }],
    }),
    'utf8',
  )

  const commonSql = 'SELECT cohort, COUNT(score) AS valid_n, AVG(score) AS mean_score FROM visits WHERE (:cohort IS NULL OR cohort IN (:cohort)) AND (:age_min IS NULL OR age >= :age_min) AND (:age_max IS NULL OR age <= :age_max) AND (:subject_id IS NULL OR subject_id = :subject_id) GROUP BY cohort ORDER BY cohort'
  const dataTableSql = commonSql.replace('FROM visits', 'FROM data')
  const commonSub = { sharedFilters: ['cohort', 'age'], focusEntity: true, focusEntityKey: 'subject_id', respectsSemanticMissing: true }

  await writeFile(
    join(wsDir, '.phytory', 'reports', 'q-sqlite.json'),
    JSON.stringify({ id: 'q-sqlite', title: 'SQLite 聚合', sourcePath: '.phytory/index/cohort.sqlite', sql: commonSql, subscribesTo: commonSub }),
    'utf8',
  )
  await writeFile(
    join(wsDir, '.phytory', 'reports', 'q-duckdb.json'),
    JSON.stringify({ id: 'q-duckdb', title: 'DuckDB 聚合', sourcePath: '.phytory/index/cohort.duckdb', sql: commonSql, subscribesTo: commonSub }),
    'utf8',
  )
  await writeFile(
    join(wsDir, '.phytory', 'reports', 'q-parquet.json'),
    JSON.stringify({ id: 'q-parquet', title: 'Parquet 聚合', sourcePath: '.phytory/index/cohort.parquet', sql: dataTableSql, subscribesTo: commonSub }),
    'utf8',
  )
  await writeFile(
    join(wsDir, '.phytory', 'reports', 'q-csv.json'),
    JSON.stringify({ id: 'q-csv', title: 'CSV 聚合', sourcePath: '.phytory/index/cohort.csv', sql: dataTableSql, subscribesTo: commonSub }),
    'utf8',
  )

  const handler = createWorkspaceReportsHandler(makeCtx({ workspaces: { wsQ: { id: 'wsQ', path: wsDir } } }))

  // Verify default excludeSemanticMissing=true excludes -4, 88, 99, 8888, 9999 across ALL 4 engines
  for (const reportId of ['q-sqlite', 'q-duckdb', 'q-parquet', 'q-csv']) {
    const excluded = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/query', {
      workspaceId: 'wsQ',
      reportId,
      sharedFilters: { cohort: ['A'], age: { min: 55, max: 75 } },
    }))
    assert.equal(excluded.status, 200, `${reportId} failed: ${JSON.stringify(excluded.json)}`)
    assert.equal(excluded.json.ok, true)
    assert.equal(excluded.json.cached, false)
    assert.equal(excluded.json.table.rows.length, 1)
    assert.equal(excluded.json.table.rows[0].valid_n, 2, `${reportId} should exclude all 5 sentinel codes`)
    assert.equal(excluded.json.table.rows[0].mean_score, 25, `${reportId} mean_score should be 25`)
    assert.equal(excluded.json.card.excludeSemanticMissing, true)

    // Repeat identical request -> cache HIT
    const cachedHit = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/query', {
      workspaceId: 'wsQ',
      reportId,
      sharedFilters: { cohort: ['A'], age: { min: 55, max: 75 } },
    }))
    assert.equal(cachedHit.status, 200)
    assert.equal(cachedHit.json.cached, true)

    // Toggle excludeSemanticMissing=false -> cache MISS and sentinel codes included verbatim
    const included = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/query', {
      workspaceId: 'wsQ',
      reportId,
      sharedFilters: { cohort: ['A'], age: { min: 55, max: 75 } },
      excludeSemanticMissing: false,
    }))
    assert.equal(included.status, 200)
    assert.equal(included.json.cached, false)
    assert.equal(included.json.table.rows[0].valid_n, 7, `${reportId} should include all 5 sentinel codes when disabled`)
    assert.ok(included.json.table.rows[0].mean_score > 2700, `${reportId} mean should include 8888/9999`)
    assert.equal(included.json.card.excludeSemanticMissing, false)
  }

  // Focused entity filters down to S2 only and isolates cache key
  const focused = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/query', {
    workspaceId: 'wsQ',
    reportId: 'q-sqlite',
    sharedFilters: { cohort: ['A'], age: { min: 55, max: 75 } },
    focusedEntity: { key: 'subject_id', value: 'S2', label: 'S2' },
  }))
  assert.equal(focused.status, 200)
  assert.equal(focused.json.cached, false)
  assert.equal(focused.json.table.rows.length, 1)
  assert.equal(focused.json.table.rows[0].valid_n, 1)
  assert.equal(focused.json.table.rows[0].mean_score, 30)
  assert.deepEqual(focused.json.card.focusedEntity, { key: 'subject_id', value: 'S2', label: 'S2' })

  // Parameterization defense: SQL injection string in focusedEntity.value returns 0 rows safely
  const injAttempt = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/query', {
    workspaceId: 'wsQ',
    reportId: 'q-sqlite',
    focusedEntity: { key: 'subject_id', value: "S1' OR '1'='1" },
  }))
  assert.equal(injAttempt.status, 200)
  assert.equal(injAttempt.json.table.rows.length, 0)

  // Invalid excludeSemanticMissing or unknown sharedFilter key fails closed with 400
  const badToggle = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/query', {
    workspaceId: 'wsQ',
    reportId: 'q-sqlite',
    excludeSemanticMissing: 'yes',
  }))
  assert.equal(badToggle.status, 400)

  const unknownShared = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/query', {
    workspaceId: 'wsQ',
    reportId: 'q-sqlite',
    sharedFilters: { unknown_key: 'x' },
  }))
  assert.equal(unknownShared.status, 400)

  // WITH ... SELECT CTE query + semantic missing masking works cleanly on SQLite and DuckDB
  await writeFile(
    join(wsDir, '.phytory', 'reports', 'q-cte.json'),
    JSON.stringify({
      id: 'q-cte',
      title: 'CTE 聚合',
      sourcePath: '.phytory/index/cohort.duckdb',
      sql: 'WITH subset AS (SELECT cohort, score FROM visits WHERE cohort = :cohort) SELECT cohort, COUNT(score) AS valid_n, AVG(score) AS mean_score FROM subset GROUP BY cohort',
      filters: [{ key: 'cohort', label: '队列', type: 'select', options: ['A', 'B'], defaultValue: 'A' }],
      subscribesTo: { respectsSemanticMissing: true },
    }),
    'utf8',
  )
  const cteRes = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/query', {
    workspaceId: 'wsQ',
    reportId: 'q-cte',
    filters: { cohort: 'A' },
  }))
  assert.equal(cteRes.status, 200)
  assert.equal(cteRes.json.table.rows[0].valid_n, 2)
  assert.equal(cteRes.json.table.rows[0].mean_score, 25)

  // Reserved stage config slugs cannot be overwritten via /save-preset
  for (const reservedSlug of ['stage', 'analysis-index', 'variable-dictionary']) {
    const reservedRes = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/save-preset', {
      workspaceId: 'wsQ',
      slug: reservedSlug,
      confirmed: true,
      preset: { title: 'Overwrite Attempt', sourcePath: '.phytory/index/cohort.sqlite', sql: 'SELECT 1' },
    }))
    assert.equal(reservedRes.status, 400)
  }

  // Defense-in-depth: workspace-reports.py rejects malformed column identifier in --missing-codes-json
  await assert.rejects(() => execFileAsync(
    pyBin,
    [
      '-E', '-s', pythonQueryScriptPath,
      '--engine', 'duckdb',
      '--path', duckPath,
      '--sql', 'SELECT COUNT(score) FROM visits',
      '--missing-codes-json', JSON.stringify({ 'score; DROP TABLE visits': [-4] }),
    ],
    { shell: false, timeout: 10_000 },
  ))
})

test('ADR-0020 /list loads indexes/ & dictionaries/ subdirectories and rejects symlinked stage manifests', async (t) => {
  const wsDir = await mkdtemp(join(tmpdir(), 'phytory-reports-v2-sym-'))
  const outsideDir = await mkdtemp(join(tmpdir(), 'phytory-reports-v2-out-'))
  t.after(() => rm(wsDir, { recursive: true, force: true }))
  t.after(() => rm(outsideDir, { recursive: true, force: true }))

  await mkdir(join(wsDir, '.phytory', 'index'), { recursive: true })
  await mkdir(join(wsDir, '.phytory', 'reports', 'indexes'), { recursive: true })
  await mkdir(join(wsDir, '.phytory', 'reports', 'dictionaries'), { recursive: true })

  const dbPath = join(wsDir, '.phytory', 'index', 'sub.sqlite')
  const db = new DatabaseSync(dbPath)
  db.exec('CREATE TABLE t (x INTEGER)')
  db.close()

  await writeFile(
    join(wsDir, '.phytory', 'reports', 'indexes', 'main-idx.json'),
    JSON.stringify({ id: 'sub-idx', indexPath: '.phytory/index/sub.sqlite', indexFingerprint: 'sub-fp-1' }),
    'utf8',
  )
  await writeFile(
    join(wsDir, '.phytory', 'reports', 'dictionaries', 'main-dict.json'),
    JSON.stringify({ id: 'sub-dict', title: '子目录字典', defaultMissingCodes: [-4], variables: [{ name: 'x', label: '指标 X' }] }),
    'utf8',
  )
  const evilStage = join(outsideDir, 'evil-stage.json')
  await writeFile(evilStage, JSON.stringify({ defaultViewId: 'evil', stageViews: [{ id: 'evil', title: 'Evil' }] }), 'utf8')
  await symlink(evilStage, join(wsDir, '.phytory', 'reports', 'stage.json'))

  const handler = createWorkspaceReportsHandler(makeCtx({ workspaces: { wsSym: { id: 'wsSym', path: wsDir } } }))
  const res = await callHandler(handler, mockReq('GET', '/thoughtdag/api/workbench/reports/list?workspaceId=wsSym'))
  assert.equal(res.status, 200)
  assert.equal(res.json.analysisIndex.id, 'sub-idx')
  assert.equal(res.json.variableDictionary.id, 'sub-dict')
  assert.equal(res.json.stageViews.length, 0)
  assert.ok(res.json.warnings.some((w) => w.includes('stage.json')))
})

test('ADR-0020 /query merges stageViews sharedFilters, allows subset queries with unrelated required filters, and rejects undeclared keys (Finding 6)', async (t) => {
  const wsDir = await mkdtemp(join(tmpdir(), 'phytory-reports-v2-f6-'))
  const wsZeroDir = await mkdtemp(join(tmpdir(), 'phytory-reports-v2-f6-zero-'))
  t.after(() => rm(wsDir, { recursive: true, force: true }))
  t.after(() => rm(wsZeroDir, { recursive: true, force: true }))

  await mkdir(join(wsDir, '.phytory', 'index'), { recursive: true })
  await mkdir(join(wsDir, '.phytory', 'reports'), { recursive: true })
  await mkdir(join(wsZeroDir, '.phytory', 'index'), { recursive: true })
  await mkdir(join(wsZeroDir, '.phytory', 'reports'), { recursive: true })

  for (const dir of [wsDir, wsZeroDir]) {
    const db = new DatabaseSync(join(dir, '.phytory', 'index', 'items.sqlite'))
    db.exec('CREATE TABLE items (id TEXT, sub_tier TEXT, age INTEGER)')
    db.exec("INSERT INTO items VALUES ('I1', 'T1', 50), ('I2', 'T2', 70)")
    db.close()
  }

  // Workspace declares a REQUIRED filter `cohort`, an optional range filter `age`, and a stageView-scoped filter `sub_tier`
  await writeFile(
    join(wsDir, '.phytory', 'reports', 'stage.json'),
    JSON.stringify({
      schemaVersion: 'workspace-report-stage/2',
      sharedFilters: [
        {
          key: 'cohort',
          label: '队列',
          type: 'select',
          required: true,
          options: [{ value: 'A', label: 'A' }, { value: 'B', label: 'B' }],
        },
        {
          key: 'age',
          label: '年龄',
          type: 'range',
          required: false,
          defaultValue: { min: 40, max: 60 },
          min: 18,
          max: 100,
        },
      ],
      stageViews: [
        { id: 'ws-main', title: '工作区视角', sharedFilters: [] },
        {
          id: 'sub-view',
          title: '子视角',
          sharedFilters: [
            {
              key: 'sub_tier',
              label: '分层',
              type: 'select',
              required: false,
              options: [{ value: 'T1', label: 'T1' }, { value: 'T2', label: 'T2' }],
            },
          ],
        },
      ],
    }),
    'utf8',
  )

  await writeFile(
    join(wsDir, '.phytory', 'reports', 'sub-tier-card.json'),
    JSON.stringify({
      id: 'sub-tier-card',
      title: '子视角过滤卡片',
      sourcePath: '.phytory/index/items.sqlite',
      sql: 'SELECT id, sub_tier, age FROM items WHERE (:sub_tier IS NULL OR sub_tier = :sub_tier) AND (:age_min IS NULL OR age >= :age_min) AND (:age_max IS NULL OR age <= :age_max) ORDER BY id',
      subscribesTo: { sharedFilters: ['sub_tier', 'age'] },
    }),
    'utf8',
  )

  await writeFile(
    join(wsZeroDir, '.phytory', 'reports', 'plain-card.json'),
    JSON.stringify({
      id: 'plain-card',
      title: '无共享筛选卡片',
      sourcePath: '.phytory/index/items.sqlite',
      sql: 'SELECT id FROM items ORDER BY id',
    }),
    'utf8',
  )

  const handler = createWorkspaceReportsHandler(
    makeCtx({ workspaces: { wsF6: { id: 'wsF6', path: wsDir } } }),
  )

  const listRes = await callHandler(handler, mockReq('GET', '/thoughtdag/api/workbench/reports/list?workspaceId=wsF6'))
  assert.equal(listRes.status, 200)
  assert.deepEqual(listRes.json.sharedFilters.map((f) => f.key), ['cohort', 'age', 'sub_tier'])

  const querySubTier = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/query', {
    workspaceId: 'wsF6',
    reportId: 'sub-tier-card',
    sharedFilters: { sub_tier: 'T2' },
  }))
  assert.equal(querySubTier.status, 200, JSON.stringify(querySubTier.json))
  assert.deepEqual(querySubTier.json.table.rows.map((r) => r.id), ['I2'])

  const queryClearAge = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/query', {
    workspaceId: 'wsF6',
    reportId: 'sub-tier-card',
    sharedFilters: { age: null },
  }))
  assert.equal(queryClearAge.status, 200, JSON.stringify(queryClearAge.json))
  assert.equal(queryClearAge.json.table.rows.length, 2)

  const badOption = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/query', {
    workspaceId: 'wsF6',
    reportId: 'sub-tier-card',
    sharedFilters: { sub_tier: 'NOT_A_TIER' },
  }))
  assert.equal(badOption.status, 400)

  const zeroHandler = createWorkspaceReportsHandler(
    makeCtx({ workspaces: { wsZero: { id: 'wsZero', path: wsZeroDir } } }),
  )
  const undeclared = await callHandler(zeroHandler, mockReq('POST', '/thoughtdag/api/workbench/reports/query', {
    workspaceId: 'wsZero',
    reportId: 'plain-card',
    sharedFilters: { sneaky: 'x' },
  }))
  assert.equal(undeclared.status, 400)
})

test('POST /data-slice reads >64KB workspace CSV/TSV/JSON and Analysis Index slices with projection/pagination and fails closed on symlinks, traversal, and ledgers', async (t) => {
  const rootDir = await mkdtemp(join(tmpdir(), 'phytory-data-slice-'))
  t.after(async () => {
    await rm(rootDir, { recursive: true, force: true })
  })
  const wsDir = join(rootDir, 'ws')
  const outsideDir = join(rootDir, 'outside')
  await mkdir(join(wsDir, 'datasets'), { recursive: true })
  await mkdir(join(wsDir, '.phytory', 'reports'), { recursive: true })
  await mkdir(join(wsDir, '.phytory', 'index'), { recursive: true })
  await mkdir(join(wsDir, '.phytory', 'human-records'), { recursive: true })
  await mkdir(outsideDir, { recursive: true })

  // 1. Write a > 80 KB CSV with 2,000 rows, leading-zero IDs, quoted commas, and numeric columns
  const csvLines = ['subject_id,arm,score,note']
  for (let i = 1; i <= 2000; i += 1) {
    const id = String(i).padStart(5, '0')
    const arm = i % 2 === 0 ? 'treatment' : 'control'
    const score = (10 + (i % 90) * 0.25).toFixed(2)
    csvLines.push(`${id},${arm},${score},"cohort, sample #${i}"`)
  }
  const csvContent = csvLines.join('\n')
  assert.ok(Buffer.byteLength(csvContent, 'utf8') > 64 * 1024, 'CSV fixture must exceed 64 KB')
  await writeFile(join(wsDir, 'datasets', 'cohort-large.csv'), csvContent, 'utf8')

  // 2. Write a TSV and a JSON dataset
  await writeFile(
    join(wsDir, 'datasets', 'genes.tsv'),
    ['gene\tlog2fc\tsignificant', 'GENE1\t2.45\ttrue', 'GENE2\t-1.12\tfalse', 'GENE3\t0.08\tfalse'].join('\n'),
    'utf8',
  )
  await writeFile(
    join(wsDir, 'datasets', 'metrics.json'),
    JSON.stringify({
      rows: [
        { model: 'M1', auc: 0.91, n: 150 },
        { model: 'M2', auc: 0.87, n: 150 },
      ],
    }),
    'utf8',
  )

  // 3. Write an Analysis Index SQLite database + manifest
  const idxDbPath = join(wsDir, '.phytory', 'index', 'cohort.sqlite')
  const db = new DatabaseSync(idxDbPath)
  db.exec('CREATE TABLE biomarker_summary (marker TEXT, arm TEXT, effect REAL);')
  db.exec(`
    INSERT INTO biomarker_summary (marker, arm, effect) VALUES
      ('BM-01', 'treatment', 0.84),
      ('BM-02', 'treatment', 0.62),
      ('BM-03', 'control', 0.19);
  `)
  db.close()

  await writeFile(
    join(wsDir, '.phytory', 'reports', 'analysis-index.json'),
    JSON.stringify({
      id: 'cohort-main',
      title: '队列索引',
      indexPath: '.phytory/index/cohort.sqlite',
      engine: 'sqlite',
      indexFingerprint: 'fp-cohort-1',
      tables: [{ name: 'biomarker_summary', kind: 'summary' }],
    }),
    'utf8',
  )

  // 4. Write outside secret + escaping symlink + human ledger
  const outsideCsv = join(outsideDir, 'secret.csv')
  await writeFile(outsideCsv, 'secret\ntop-secret', 'utf8')
  await symlink(outsideCsv, join(wsDir, 'datasets', 'escape-link.csv'))
  await writeFile(join(wsDir, '.phytory', 'human-records', 'ledger.json'), '[{"private":true}]', 'utf8')

  const handler = createWorkspaceReportsHandler(
    makeCtx({ workspaces: { wsData: { id: 'wsData', path: wsDir } } }),
  )

  // Query >64KB CSV with filter (arm=treatment -> 1000 matching rows), projection, offset=10, limit=25
  const csvRes = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/data-slice', {
    workspaceId: 'wsData',
    path: 'datasets/cohort-large.csv',
    columns: ['subject_id', 'score'],
    filterColumn: 'arm',
    filterValue: 'treatment',
    offset: 10,
    limit: 25,
  }))
  assert.equal(csvRes.status, 200, JSON.stringify(csvRes.json))
  assert.equal(csvRes.json.ok, true)
  assert.equal(csvRes.json.totalRows, 1000)
  assert.equal(csvRes.json.returnedRows, 25)
  assert.equal(csvRes.json.truncated, true)
  assert.deepEqual(csvRes.json.columns, ['subject_id', 'score'])
  // 11th treatment row is i = 22 -> "00022" (leading zeros preserved!)
  assert.equal(csvRes.json.rows[0].subject_id, '00022')
  assert.equal(typeof csvRes.json.rows[0].score, 'number')
  assert.equal(Object.hasOwn(csvRes.json.rows[0], 'note'), false)
  const scoreSchema = csvRes.json.schema.find((col) => col.name === 'score')
  assert.equal(scoreSchema?.type, 'number')
  assert.equal(typeof scoreSchema?.min, 'number')
  assert.equal(typeof scoreSchema?.max, 'number')

  // Query TSV
  const tsvRes = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/data-slice', {
    workspaceId: 'wsData',
    path: 'datasets/genes.tsv',
  }))
  assert.equal(tsvRes.status, 200)
  assert.equal(tsvRes.json.rows.length, 3)
  assert.equal(tsvRes.json.rows[0].log2fc, 2.45)
  assert.equal(tsvRes.json.rows[0].significant, true)

  // Query JSON object with { rows: [...] }
  const jsonRes = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/data-slice', {
    workspaceId: 'wsData',
    path: 'datasets/metrics.json',
  }))
  assert.equal(jsonRes.status, 200)
  assert.equal(jsonRes.json.rows.length, 2)
  assert.equal(jsonRes.json.rows[0].auc, 0.91)

  // Query Analysis Index slice
  const idxRes = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/data-slice', {
    workspaceId: 'wsData',
    analysisIndexId: 'cohort-main',
    table: 'biomarker_summary',
    columns: ['marker', 'effect'],
    filterColumn: 'arm',
    filterValue: 'treatment',
    limit: 10,
  }))
  assert.equal(idxRes.status, 200, JSON.stringify(idxRes.json))
  assert.equal(idxRes.json.sourceKind, 'analysis_index')
  assert.equal(idxRes.json.rows.length, 2)
  assert.deepEqual(idxRes.json.columns, ['marker', 'effect'])
  assert.equal(idxRes.json.rows[0].marker, 'BM-01')

  // Security rejections: escaping symlink, traversal, absolute path, human ledger, undeclared index table
  const symlinkRes = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/data-slice', {
    workspaceId: 'wsData',
    path: 'datasets/escape-link.csv',
  }))
  assert.equal(symlinkRes.status, 403)

  const traversalRes = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/data-slice', {
    workspaceId: 'wsData',
    path: '../outside/secret.csv',
  }))
  assert.ok(traversalRes.status === 400 || traversalRes.status === 403)

  const ledgerRes = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/data-slice', {
    workspaceId: 'wsData',
    path: '.phytory/human-records/ledger.json',
  }))
  assert.ok(ledgerRes.status === 400 || ledgerRes.status === 403)

  const badTableRes = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/data-slice', {
    workspaceId: 'wsData',
    analysisIndexId: 'cohort-main',
    table: 'undeclared_table',
  }))
  assert.ok(badTableRes.status === 400 || badTableRes.status === 403)
})

test('POST /save-view persists .phytory/views/<viewId>.json under realpath/slug confinement and GET /list loads saved views as Preset Reports', async (t) => {
  const rootDir = await mkdtemp(join(tmpdir(), 'phytory-save-view-'))
  t.after(async () => {
    await rm(rootDir, { recursive: true, force: true })
  })
  const wsDir = join(rootDir, 'ws')
  await mkdir(wsDir, { recursive: true })

  const handler = createWorkspaceReportsHandler(
    makeCtx({ workspaces: { wsViews: { id: 'wsViews', path: wsDir } } }),
  )

  const validCode = [
    'd = WorkspaceData("datasets/cohort.csv", { limit: 100 })',
    't = DataTable(["id", "score"], d, "队列视图")',
    'root = Stack([t])',
  ].join('\n')

  // Reject unconfirmed save
  const unconfirmed = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/save-view', {
    workspaceId: 'wsViews',
    viewId: 'cohort-overview',
    confirmed: false,
    view: {
      title: '队列总览',
      blocks: [{ id: 'g1', kind: 'generative_layout', payload: { code: validCode } }],
    },
  }))
  assert.equal(unconfirmed.status, 400)

  // Reject traversal viewId
  const badSlug = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/save-view', {
    workspaceId: 'wsViews',
    viewId: '../escape',
    confirmed: true,
    view: {
      title: 'Bad',
      blocks: [{ id: 'g1', kind: 'generative_layout', payload: { code: validCode } }],
    },
  }))
  assert.equal(badSlug.status, 400)

  // Confirmed save persists .phytory/views/cohort-overview.json (accepting saveStageViewToWorkspace's schema_version + updatedAt)
  const saved = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/save-view', {
    workspaceId: 'wsViews',
    viewId: 'cohort-overview',
    confirmed: true,
    view: {
      schema_version: 'phytory-workspace-view/1',
      title: '队列总览视图',
      subtitle: '已保存工作区探索视图',
      span: 'wide',
      blocks: [{ id: 'g1', kind: 'generative_layout', title: '探索表', payload: { code: validCode } }],
      updatedAt: '2026-12-14T22:00:00.000Z',
    },
  }))
  assert.equal(saved.status, 201, JSON.stringify(saved.json))
  assert.equal(saved.json.ok, true)
  assert.equal(saved.json.relativePath, '.phytory/views/cohort-overview.json')
  const persistedJson = JSON.parse(await readFile(join(wsDir, '.phytory', 'views', 'cohort-overview.json'), 'utf8'))
  assert.equal(persistedJson.viewId, 'cohort-overview')
  assert.equal(persistedJson.readOnly, true)

  // Also save a Route B micro-app artifact view into .phytory/views/ via the unified /save-view route (#257)
  const artifactDir = join(wsDir, '.phytory', 'artifacts', 'flow-field')
  await mkdir(artifactDir, { recursive: true })
  await writeFile(
    join(artifactDir, 'index.html'),
    '<!doctype html><html><head><title>涡量场微应用</title></head><body><canvas id="c"></canvas></body></html>',
    'utf8',
  )

  // Guard 1: Reject unconfirmed micro-app view save
  const unconfirmedRouteB = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/save-view', {
    workspaceId: 'wsViews',
    viewId: 'flow-field-saved',
    confirmed: false,
    view: {
      kind: 'generative_artifact',
      artifactId: 'flow-field',
      title: '未确认微应用视图',
    },
  }))
  assert.equal(unconfirmedRouteB.status, 400)

  // Guard 2: Reject all RESERVED_REPORT_SLUGS (stage / analysis-index / variable-dictionary) for micro-app views
  for (const reservedSlug of ['stage', 'analysis-index', 'variable-dictionary', 'STAGE']) {
    const reservedRes = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/save-view', {
      workspaceId: 'wsViews',
      viewId: reservedSlug,
      confirmed: true,
      view: {
        kind: 'generative_artifact',
        artifactId: 'flow-field',
        title: '试图覆盖保留名配置',
      },
    }))
    assert.equal(reservedRes.status, 400, `Expected 400 for reserved slug ${reservedSlug}`)
  }

  // Guard 3: Reject symlink escape on .phytory/views/<viewId>.json target file
  const outsideTarget = join(rootDir, 'outside-hijack.json')
  await writeFile(outsideTarget, '{"original":true}\n', 'utf8')
  const symlinkedViewPath = join(wsDir, '.phytory', 'views', 'symlink-hijack.json')
  await symlink(outsideTarget, symlinkedViewPath)
  const symlinkEscapeRes = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/save-view', {
    workspaceId: 'wsViews',
    viewId: 'symlink-hijack',
    confirmed: true,
    view: {
      kind: 'generative_artifact',
      artifactId: 'flow-field',
      title: '试图通过软链越界写盘',
    },
  }))
  assert.equal(symlinkEscapeRes.status, 403)
  assert.equal(await readFile(outsideTarget, 'utf8'), '{"original":true}\n')
  await rm(symlinkedViewPath, { force: true })

  // Confirmed micro-app save succeeds via /thoughtdag/api/workbench/reports/save-view
  const savedRouteB = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/save-view', {
    workspaceId: 'wsViews',
    viewId: 'flow-field-saved',
    confirmed: true,
    view: {
      kind: 'generative_artifact',
      artifactId: 'flow-field',
      title: '已保存涡量场微应用',
      description: '三维流场切片交互微应用',
    },
  }))
  assert.equal(savedRouteB.status, 201, JSON.stringify(savedRouteB.json))
  assert.equal(savedRouteB.json.ok, true)
  assert.equal(savedRouteB.json.relativePath, '.phytory/views/flow-field-saved.json')

  // GET /list automatically loads BOTH Route A and Route B .phytory/views/*.json without validation warnings
  const listRes = await callHandler(handler, mockReq('GET', '/thoughtdag/api/workbench/reports/list?workspaceId=wsViews'))
  assert.equal(listRes.status, 200)
  assert.deepEqual(listRes.json.warnings, [])
  assert.equal(listRes.json.presets.workspaceLocalCount, 2)
  const loadedCard = listRes.json.cards.find((c) => c.id === 'cohort-overview')
  assert.ok(loadedCard)
  assert.equal(loadedCard.viewId, 'cohort-overview')
  assert.equal(loadedCard.kind, 'preset')
  assert.equal(loadedCard.source, 'workspace_view')
  assert.equal(loadedCard.blocks?.[0]?.kind, 'generative_layout')

  const loadedArtifactCard = listRes.json.cards.find((c) => c.id === 'flow-field-saved')
  assert.ok(loadedArtifactCard)
  assert.equal(loadedArtifactCard.viewId, 'flow-field-saved')
  assert.equal(loadedArtifactCard.kind, 'artifact')
  assert.equal(loadedArtifactCard.source, 'workspace_view')
  assert.equal(loadedArtifactCard.status, 'ready')
  assert.equal(
    loadedArtifactCard.isolatedPanelUrl,
    '/workspace-assets/wsViews/.phytory/artifacts/flow-field/index.html?rev=1',
  )
  assert.equal(loadedArtifactCard.provenance?.artifactId, 'flow-field')
  assert.equal(loadedArtifactCard.provenance?.revision, 1)
  assert.equal(
    loadedArtifactCard.provenance?.panelUrl,
    '/workspace-assets/wsViews/.phytory/artifacts/flow-field/index.html?rev=1',
  )

  // Parity check: host /list card matches shared protocol buildReportStageCardFromArtifact shape
  const { buildReportStageCardFromArtifact } = await import('../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs')
  const expectedFromProtocol = buildReportStageCardFromArtifact({
    scopeId: 'wsViews',
    artifactId: 'flow-field',
    viewId: 'flow-field-saved',
    title: '已保存涡量场微应用',
    description: '三维流场切片交互微应用',
    entry: 'index.html',
    revision: 1,
    source: 'workspace_view',
    fingerprint: loadedArtifactCard.fingerprint,
    viewPath: '.phytory/views/flow-field-saved.json',
    savedRevision: savedRouteB.json.view.savedRevision,
    savedHash: savedRouteB.json.view.savedHash,
    savedAt: savedRouteB.json.view.savedAt,
  })
  assert.deepEqual(loadedArtifactCard, expectedFromProtocol)

  // Guard 4: Saving a micro-app view via /save-view invalidates host report cache for that (workspaceId, viewId)
  const { DatabaseSync } = await import('node:sqlite')
  const dbPath = join(wsDir, 'cache-probe.sqlite')
  const db = new DatabaseSync(dbPath)
  db.exec('CREATE TABLE metrics (id INTEGER PRIMARY KEY, val INTEGER); INSERT INTO metrics VALUES (1, 42);')
  db.close()

  await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/save-preset', {
    workspaceId: 'wsViews',
    slug: 'flow-field-cache-test',
    confirmed: true,
    preset: {
      id: 'flow-field-cache-test',
      title: '缓存校验预设',
      sourcePath: 'cache-probe.sqlite',
      sql: 'SELECT id, val FROM metrics',
      filters: [],
      maxRows: 10,
      view: 'table',
    },
  }))
  const q1 = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/query', {
    workspaceId: 'wsViews',
    reportId: 'flow-field-cache-test',
    filters: {},
  }))
  assert.equal(q1.status, 200)
  assert.equal(q1.json.cached, false)

  const q2 = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/query', {
    workspaceId: 'wsViews',
    reportId: 'flow-field-cache-test',
    filters: {},
  }))
  assert.equal(q2.status, 200)
  assert.equal(q2.json.cached, true)

  const saveInvalidating = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/save-view', {
    workspaceId: 'wsViews',
    viewId: 'flow-field-cache-test',
    confirmed: true,
    view: {
      kind: 'generative_artifact',
      artifactId: 'flow-field',
      title: '缓存失效校验微应用视图',
    },
  }))
  assert.equal(saveInvalidating.status, 201)

  const q3AfterSaveView = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/query', {
    workspaceId: 'wsViews',
    reportId: 'flow-field-cache-test',
    filters: {},
  }))
  assert.equal(q3AfterSaveView.status, 200)
  assert.equal(q3AfterSaveView.json.cached, false, 'POST /save-view must invalidate host report cache')
})

test('hydrateSavedViewStageCard rejects symlinked intermediate entry segments and symlinked .revisions directories', async (t) => {
  const { hydrateSavedViewStageCard } = await import('./workspace-views-persistence.mjs')
  const { symlink } = await import('node:fs/promises')
  const rootDir = await mkdtemp(join(tmpdir(), 'phytory-views-symlink-'))
  t.after(() => rm(rootDir, { recursive: true, force: true }))

  const wsDir = join(rootDir, 'ws')
  const outsideDir = join(rootDir, 'outside')
  await mkdir(join(outsideDir, 'nested'), { recursive: true })
  await writeFile(join(outsideDir, 'nested', 'index.html'), '<!doctype html><title>escaped</title>', 'utf8')
  await writeFile(join(outsideDir, 'manifest.json'), JSON.stringify({ currentRevision: 99 }), 'utf8')

  // Case 1: nested entry with symlinked intermediate directory (`sub` -> outside/nested)
  const nestedArtDir = join(wsDir, '.phytory', 'artifacts', 'nested-symlink')
  await mkdir(nestedArtDir, { recursive: true })
  await symlink(join(outsideDir, 'nested'), join(nestedArtDir, 'sub'))

  const nestedCard = await hydrateSavedViewStageCard({
    savedView: {
      kind: 'generative_artifact',
      viewId: 'nested-symlink-view',
      artifactId: 'nested-symlink',
      entry: 'sub/index.html',
      title: '嵌套符号链接逃逸校验',
      savedRevision: 2,
    },
    workspacePath: wsDir,
    workspaceId: 'wsSym',
  })
  assert.equal(nestedCard.status, 'unavailable', 'symlinked intermediate entry directory must be rejected')

  // Case 2: real entry file, but `.revisions` directory is a symlink pointing outside workspace
  const revArtDir = join(wsDir, '.phytory', 'artifacts', 'rev-symlink')
  await mkdir(revArtDir, { recursive: true })
  await writeFile(join(revArtDir, 'index.html'), '<!doctype html><title>ok</title>', 'utf8')
  await symlink(outsideDir, join(revArtDir, '.revisions'))

  const revCard = await hydrateSavedViewStageCard({
    savedView: {
      kind: 'generative_artifact',
      viewId: 'rev-symlink-view',
      artifactId: 'rev-symlink',
      entry: 'index.html',
      title: '版本目录符号链接校验',
      savedRevision: 3,
    },
    workspacePath: wsDir,
    workspaceId: 'wsSym',
  })
  assert.equal(revCard.status, 'ready')
  assert.equal(revCard.provenance?.revision, 3, 'symlinked .revisions/manifest.json must not be read')
})
