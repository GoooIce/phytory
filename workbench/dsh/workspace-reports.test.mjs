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
import { clearRegisteredDomainReportExtensions } from './domain-extensions.mjs'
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
  t.after(() => clearRegisteredDomainReportExtensions())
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

test('domain pack presets forward read-only sidecar queries and degrade cleanly when circuit-open or unsafe', async (t) => {
  t.after(() => clearRegisteredDomainReportExtensions())

  const domainExtensions = [
    {
      id: 'qc-pack',
      name: 'QC Pack',
      reportPresets: [
        {
          id: 'qc-summary',
          title: '质控总览',
          mode: 'sidecar',
          endpoint: '/reports/qc',
          method: 'POST',
          filters: [{ key: 'batch', label: '批次', type: 'text', defaultValue: 'B1' }],
        },
        {
          id: 'qc-panel',
          title: '质控微面板',
          mode: 'isolated-panel',
          isolatedPanelUrl: '/domain-packs/qc-pack/mini.html',
        },
      ],
    },
  ]

  // 1. Circuit-open sidecar degrades cleanly on both /list and /query
  const circuitOpenMap = new Map([['qc-pack', { baseUrl: null, status: 'circuit_open' }]])
  const degradedHandler = createWorkspaceReportsHandler(makeCtx(), {
    domainExtensions,
    sidecarEndpoints: circuitOpenMap,
  })
  const degradedList = await callHandler(degradedHandler, mockReq('GET', '/thoughtdag/api/workbench/reports/list'))
  assert.equal(degradedList.status, 200)
  const degradedCard = degradedList.json.cards.find((c) => c.id === 'qc-summary')
  assert.equal(degradedCard.status, 'degraded')

  const degradedQuery = await callHandler(degradedHandler, mockReq('POST', '/thoughtdag/api/workbench/reports/query', {
    reportId: 'qc-summary',
  }))
  assert.equal(degradedQuery.status, 200)
  assert.equal(degradedQuery.json.ok, false)
  assert.equal(degradedQuery.json.degraded, true)
  assert.equal(degradedQuery.json.status, 'degraded')

  // Isolated panel preset still works cleanly
  const panelQuery = await callHandler(degradedHandler, mockReq('POST', '/thoughtdag/api/workbench/reports/query', {
    reportId: 'qc-panel',
  }))
  assert.equal(panelQuery.status, 200)
  assert.equal(panelQuery.json.ok, true)
  assert.equal(panelQuery.json.card.isolatedPanelUrl, '/domain-packs/qc-pack/mini.html')

  // 2. Ready loopback sidecar forwards read-only POST and normalizes response
  let seenHeaders = null
  const readyMap = new Map([['qc-pack', { baseUrl: 'http://127.0.0.1:49152', status: 'ready' }]])
  const readyHandler = createWorkspaceReportsHandler(makeCtx(), {
    domainExtensions,
    sidecarEndpoints: readyMap,
    fetchFn: async (_url, init) => {
      seenHeaders = init.headers
      return new Response(JSON.stringify({
        title: '质控总览（批次 B1）',
        fingerprint: 'qc-v1',
        blocks: [{ id: 'b1', kind: 'summary', markdown: '全部样本通过。' }],
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    },
  })
  const okQuery = await callHandler(readyHandler, mockReq('POST', '/thoughtdag/api/workbench/reports/query', {
    reportId: 'qc-summary',
    filters: { batch: 'B1' },
  }))
  assert.equal(okQuery.status, 200)
  assert.equal(okQuery.json.ok, true)
  assert.equal(seenHeaders['x-phytory-report-readonly'], '1')
  assert.equal(okQuery.json.card.title, '质控总览（批次 B1）')

  // 3. Sidecar returning unsafe raw HTML is rejected fail-closed
  const unsafeHandler = createWorkspaceReportsHandler(makeCtx(), {
    domainExtensions,
    sidecarEndpoints: readyMap,
    fetchFn: async () => new Response(JSON.stringify({
      title: 'Bad',
      blocks: [{ id: 'b1', kind: 'summary', markdown: '<iframe src="evil"></iframe>' }],
    }), { status: 200, headers: { 'content-type': 'application/json' } }),
  })
  const unsafeRes = await callHandler(unsafeHandler, mockReq('POST', '/thoughtdag/api/workbench/reports/query', {
    reportId: 'qc-summary',
  }))
  assert.equal(unsafeRes.status, 200)
  assert.equal(unsafeRes.json.ok, false)
  assert.equal(unsafeRes.json.degraded, true)
  assert.equal(unsafeRes.json.status, 'error')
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

test('domain reportPresets honor 5-state sidecar statuses, workspaceSignals filtering, and datasetRequirements guidance state (ADR-0017)', async (t) => {
  const plainWs = await mkdtemp(join(tmpdir(), 'phytory-reports-plain-'))
  const gitWs = await mkdtemp(join(tmpdir(), 'phytory-reports-git-'))
  t.after(() => rm(plainWs, { recursive: true, force: true }))
  t.after(() => rm(gitWs, { recursive: true, force: true }))
  await mkdir(join(gitWs, '.git'), { recursive: true })

  const domainExtensions = [
    {
      id: 'gated-pack',
      name: 'Gated Pack',
      reportPresets: [
        {
          id: 'git-only-report',
          title: 'Git 信号限定报表',
          mode: 'isolated-panel',
          isolatedPanelUrl: '/domain-packs/gated-pack/git.html',
          workspaceSignals: ['git'],
        },
        {
          id: 'dataset-gated-report',
          title: '需绑定数据集的报表',
          mode: 'sidecar',
          endpoint: '/reports/dataset',
          method: 'POST',
          datasetRequirements: ['core-index'],
        },
      ],
    },
  ]

  const ctx = makeCtx({
    workspaces: {
      plain: { id: 'plain', path: plainWs },
      git: { id: 'git', path: gitWs },
    },
  })

  // 1. workspaceSignals hides git-only-report on plain workspace, shows it on git workspace
  let fetchCalled = 0
  const readyEndpoints = new Map([['gated-pack', { baseUrl: 'http://127.0.0.1:49200', status: 'ready' }]])
  const unreadyHandler = createWorkspaceReportsHandler(ctx, {
    domainExtensions,
    sidecarEndpoints: readyEndpoints,
    domainPackBindings: { 'gated-pack': {} },
    fetchFn: async () => {
      fetchCalled += 1
      return new Response(JSON.stringify({ title: 'OK', blocks: [] }), { status: 200 })
    },
  })

  const plainList = await callHandler(unreadyHandler, mockReq('GET', '/thoughtdag/api/workbench/reports/list?workspaceId=plain'))
  assert.equal(plainList.status, 200)
  assert.equal(plainList.json.cards.some((c) => c.id === 'git-only-report'), false)

  // datasetRequirements missing -> card stays visible in unavailable guidance state with settings hint
  const gatedCard = plainList.json.cards.find((c) => c.id === 'dataset-gated-report')
  assert.ok(gatedCard, 'preset with missing datasetRequirements must stay visible with guidance')
  assert.equal(gatedCard.status, 'unavailable')
  assert.match(gatedCard.statusReason || '', /core-index|数据集|设置/)
  assert.deepEqual(gatedCard.provenance?.missingDatasetRequirements, ['core-index'])
  assert.equal(gatedCard.provenance?.guidanceRoute, 'settings')

  // Querying a preset with missing datasetRequirements short-circuits before sidecar fetch
  const gatedQuery = await callHandler(unreadyHandler, mockReq('POST', '/thoughtdag/api/workbench/reports/query', {
    workspaceId: 'plain',
    reportId: 'dataset-gated-report',
  }))
  assert.equal(gatedQuery.status, 200)
  assert.equal(gatedQuery.json.ok, false)
  assert.equal(gatedQuery.json.status, 'unavailable')
  assert.equal(fetchCalled, 0)

  // On git workspace with validated dataset binding, git-only-report is visible and dataset-gated-report is ready
  const readyHandler = createWorkspaceReportsHandler(ctx, {
    domainExtensions,
    sidecarEndpoints: readyEndpoints,
    domainPackBindings: {
      'gated-pack': {
        'core-index': { path: '/data/core', schemaVersion: '1.0', required: true },
      },
    },
    fetchFn: async () => {
      fetchCalled += 1
      return new Response(JSON.stringify({
        title: '数据集已就绪报表',
        blocks: [{ id: 'b1', kind: 'summary', markdown: '就绪。' }],
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    },
  })
  const gitList = await callHandler(readyHandler, mockReq('GET', '/thoughtdag/api/workbench/reports/list?workspaceId=git'))
  assert.equal(gitList.json.cards.some((c) => c.id === 'git-only-report'), true)
  assert.equal(gitList.json.cards.find((c) => c.id === 'dataset-gated-report')?.status, 'ready')

  const okQuery = await callHandler(readyHandler, mockReq('POST', '/thoughtdag/api/workbench/reports/query', {
    workspaceId: 'git',
    reportId: 'dataset-gated-report',
  }))
  assert.equal(okQuery.json.ok, true)
  assert.equal(fetchCalled, 1)

  // 2. 5-state sidecar statuses align cleanly: starting / restarting / degraded / stopped
  for (const [epStatus, expectedCardStatus, expectedPattern] of [
    ['starting', 'unavailable', /启动/],
    ['restarting', 'degraded', /重启/],
    ['degraded', 'degraded', /降级|熔断/],
    ['stopped', 'unavailable', /停止|未启动/],
  ]) {
    const stateHandler = createWorkspaceReportsHandler(ctx, {
      domainExtensions,
      sidecarEndpoints: new Map([['gated-pack', { baseUrl: null, status: epStatus }]]),
      domainPackBindings: {
        'gated-pack': {
          'core-index': { path: '/data/core', schemaVersion: '1.0', required: true },
        },
      },
    })
    const stateList = await callHandler(stateHandler, mockReq('GET', '/thoughtdag/api/workbench/reports/list?workspaceId=git'))
    const card = stateList.json.cards.find((c) => c.id === 'dataset-gated-report')
    assert.equal(card.status, expectedCardStatus, `status mismatch for sidecar state "${epStatus}"`)
    assert.match(card.statusReason || '', expectedPattern)
  }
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
  t.after(() => clearRegisteredDomainReportExtensions())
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
  t.after(() => clearRegisteredDomainReportExtensions())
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

test('ADR-0020 /query merges domain-pack stageViews sharedFilters, allows subset queries with unrelated required filters, and rejects undeclared keys (Finding 6)', async (t) => {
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
    db.exec('CREATE TABLE items (id TEXT, pack_tier TEXT, age INTEGER)')
    db.exec("INSERT INTO items VALUES ('I1', 'T1', 50), ('I2', 'T2', 70)")
    db.close()
  }

  // Workspace declares a REQUIRED filter `cohort` and an optional range filter `age` with defaultValue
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
      stageViews: [{ id: 'ws-main', title: '工作区视角', sharedFilters: [] }],
    }),
    'utf8',
  )

  await writeFile(
    join(wsDir, '.phytory', 'reports', 'pack-tier-card.json'),
    JSON.stringify({
      id: 'pack-tier-card',
      title: '领域视角过滤卡片',
      sourcePath: '.phytory/index/items.sqlite',
      sql: 'SELECT id, pack_tier, age FROM items WHERE (:pack_tier IS NULL OR pack_tier = :pack_tier) AND (:age_min IS NULL OR age >= :age_min) AND (:age_max IS NULL OR age <= :age_max) ORDER BY id',
      subscribesTo: { sharedFilters: ['pack_tier', 'age'] },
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

  const domainStageViews = [
    {
      id: 'pack-view',
      title: '领域扩展视角',
      sharedFilters: [
        {
          key: 'pack_tier',
          label: '领域分层',
          type: 'select',
          required: false,
          options: [{ value: 'T1', label: 'T1' }, { value: 'T2', label: 'T2' }],
        },
      ],
      readOnly: true,
    },
  ]

  const handler = createWorkspaceReportsHandler(
    makeCtx({ workspaces: { wsF6: { id: 'wsF6', path: wsDir } } }),
    { getDomainStageViews: () => domainStageViews },
  )

  // /list exposes workspace + domain-pack sharedFilters
  const listRes = await callHandler(handler, mockReq('GET', '/thoughtdag/api/workbench/reports/list?workspaceId=wsF6'))
  assert.equal(listRes.status, 200)
  assert.deepEqual(listRes.json.sharedFilters.map((f) => f.key), ['cohort', 'age', 'pack_tier'])

  // Subset /query using ONLY domain-pack filter `pack_tier` succeeds (does NOT fail on unrelated required `cohort`,
  // and does NOT silently inject untouched `age` defaultValue { min: 40, max: 60 } which would hide I2 if T2)
  const queryPackTier = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/query', {
    workspaceId: 'wsF6',
    reportId: 'pack-tier-card',
    sharedFilters: { pack_tier: 'T2' },
  }))
  assert.equal(queryPackTier.status, 200, JSON.stringify(queryPackTier.json))
  assert.deepEqual(queryPackTier.json.table.rows.map((r) => r.id), ['I2'])

  // Explicit null clear on optional range filter `age` succeeds without triggering unrelated required `cohort`
  const queryClearAge = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/query', {
    workspaceId: 'wsF6',
    reportId: 'pack-tier-card',
    sharedFilters: { age: null },
  }))
  assert.equal(queryClearAge.status, 200, JSON.stringify(queryClearAge.json))
  assert.equal(queryClearAge.json.table.rows.length, 2)

  // Invalid option for domain-pack filter `pack_tier` is rejected with 400
  const badOption = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/query', {
    workspaceId: 'wsF6',
    reportId: 'pack-tier-card',
    sharedFilters: { pack_tier: 'NOT_A_TIER' },
  }))
  assert.equal(badOption.status, 400)

  // Workspace with zero declared shared filters (and zero domain stageViews) fails closed on undeclared keys
  const zeroHandler = createWorkspaceReportsHandler(
    makeCtx({ workspaces: { wsZero: { id: 'wsZero', path: wsZeroDir } } }),
    { getDomainStageViews: () => [] },
  )
  const undeclared = await callHandler(zeroHandler, mockReq('POST', '/thoughtdag/api/workbench/reports/query', {
    workspaceId: 'wsZero',
    reportId: 'plain-card',
    sharedFilters: { sneaky: 'x' },
  }))
  assert.equal(undeclared.status, 400)
})
