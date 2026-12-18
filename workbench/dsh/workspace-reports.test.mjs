import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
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

  const noOriginPost = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/data-slice', { workspaceId: 'x' }, { origin: undefined }))
  assert.equal(noOriginPost.status, 403)

  const badMethod = await callHandler(
    handler,
    mockReq('DELETE', '/thoughtdag/api/workbench/reports/list', null, { origin: 'http://127.0.0.1:3080' }),
  )
  assert.equal(badMethod.status, 405)

  // Retired Preset Report routes (/query and /save-preset) return 404
  const retiredQuery = await callHandler(
    handler,
    mockReq('POST', '/thoughtdag/api/workbench/reports/query', { workspaceId: 'ws1', reportId: 'x' }),
  )
  assert.equal(retiredQuery.status, 404)

  const retiredSavePreset = await callHandler(
    handler,
    mockReq('POST', '/thoughtdag/api/workbench/reports/save-preset', {
      workspaceId: 'ws1',
      slug: 'legacy',
      confirmed: true,
      preset: { title: 'Retired', sourcePath: 'data/x.sqlite', sql: 'SELECT 1' },
    }),
  )
  assert.equal(retiredSavePreset.status, 404)
})

test('defense-in-depth: workspace-reports.py rejects mutating SQL and malformed missing-codes column identifiers when invoked directly', async (t) => {
  const wsDir = await mkdtemp(join(tmpdir(), 'phytory-reports-py-guard-'))
  t.after(() => rm(wsDir, { recursive: true, force: true }))

  await mkdir(join(wsDir, 'data'), { recursive: true })
  await writeFile(
    join(wsDir, 'data', 'cohort.csv'),
    'sample,cohort,value\nS1,A,12.5\nS2,B,20.0\nS3,A,31.2\n',
    'utf8',
  )

  const repoVenvPy = fileURLToPath(new URL('../../.venv/bin/python', import.meta.url))
  const pyBin = process.env.PHYTORY_PYTHON_BIN || (existsSync(repoVenvPy) ? repoVenvPy : 'python3')
  await assert.rejects(() => execFileAsync(
    pyBin,
    ['-E', '-s', pythonQueryScriptPath, '--engine', 'csv', '--path', join(wsDir, 'data', 'cohort.csv'), '--sql', 'DROP TABLE data'],
    { shell: false, timeout: 10_000 },
  ))

  const duckDbPath = join(wsDir, 'data', 'study.duckdb')
  await execFileAsync(
    pyBin,
    [
      '-E', '-s', '-c',
      `import duckdb; con = duckdb.connect(${JSON.stringify(duckDbPath)}); `
      + "con.execute('CREATE TABLE obs (id INT, grp VARCHAR, val DOUBLE)'); "
      + "con.execute(\"INSERT INTO obs VALUES (1, 'A', 10.5), (2, 'B', 25.0), (3, 'A', -4.0)\"); con.close()",
    ],
    { shell: false, timeout: 10_000 },
  )

  await assert.rejects(() => execFileAsync(
    pyBin,
    [
      '-E', '-s', pythonQueryScriptPath,
      '--engine', 'duckdb',
      '--path', duckDbPath,
      '--sql', 'SELECT COUNT(val) FROM obs',
      '--missing-codes-json', JSON.stringify({ 'val; DROP TABLE obs': [-4] }),
    ],
    { shell: false, timeout: 10_000 },
  ))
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

  // Legacy `.phytory/reports/*.json` preset files are ignored after Preset Reports retirement (ADR-0036)
  await writeFile(
    join(wsDir, '.phytory', 'reports', 'legacy-preset.json'),
    JSON.stringify({
      schemaVersion: 'workspace-report-stage/2',
      id: 'legacy-preset',
      title: '已退役预设',
      sourcePath: '.phytory/index/cohort.sqlite',
      sql: 'SELECT cohort FROM visits',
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
  assert.equal(listRes.json.warnings.length, 0)
  assert.equal(listRes.json.cards.some((c) => c.id === 'legacy-preset'), false)

  // No auto db-probe when Analysis Index exists, and raw file is untouched
  assert.equal(listRes.json.cards.some((c) => c.kind === 'db_probe'), false)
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
  const indexStatAfter = await stat(indexDbPath)
  assert.equal(indexStatAfter.mtimeMs, indexStatBefore.mtimeMs)
})

test('ADR-0020 /data-slice excludes semantic missing codes on SQLite & DuckDB Analysis Index when enabled and returns raw values when disabled', async (t) => {
  const wsDir = await mkdtemp(join(tmpdir(), 'phytory-reports-v2-slice-'))
  t.after(() => rm(wsDir, { recursive: true, force: true }))

  await mkdir(join(wsDir, '.phytory', 'index'), { recursive: true })
  await mkdir(join(wsDir, '.phytory', 'reports'), { recursive: true })

  const seedRows = [
    ['S1', 'A', 60, 20.0],
    ['S2', 'A', 70, 30.0],
    ['S3', 'B', 55, 40.0],
    ['S4', 'A', 65, -4.0],
    ['S5', 'A', 62, 8888.0],
    ['S6', 'A', 68, 9999.0],
  ]

  const sqlitePath = join(wsDir, '.phytory', 'index', 'cohort.sqlite')
  const db = new DatabaseSync(sqlitePath)
  db.exec('CREATE TABLE visits (subject_id TEXT, cohort TEXT, age INTEGER, score REAL)')
  const ins = db.prepare('INSERT INTO visits (subject_id, cohort, age, score) VALUES (?, ?, ?, ?)')
  for (const r of seedRows) ins.run(...r)
  db.close()

  const csvPath = join(wsDir, '.phytory', 'index', 'cohort.csv')
  await writeFile(
    csvPath,
    ['subject_id,cohort,age,score', ...seedRows.map((r) => r.join(','))].join('\n') + '\n',
    'utf8',
  )
  const duckPath = join(wsDir, '.phytory', 'index', 'cohort.duckdb')
  const repoVenvPy = fileURLToPath(new URL('../../.venv/bin/python', import.meta.url))
  const pyBin = process.env.PHYTORY_PYTHON_BIN || (existsSync(repoVenvPy) ? repoVenvPy : 'python3')
  await execFileAsync(
    pyBin,
    [
      '-E', '-s', '-c',
      `import duckdb; con = duckdb.connect(${JSON.stringify(duckPath)}); `
      + `con.execute("CREATE TABLE visits AS SELECT * FROM read_csv_auto('${csvPath.replaceAll("'", "''")}', header=true)"); con.close()`,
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
    join(wsDir, '.phytory', 'reports', 'analysis-index.json'),
    JSON.stringify({
      indexes: [
        {
          id: 'idx-sqlite',
          indexPath: '.phytory/index/cohort.sqlite',
          engine: 'sqlite',
          indexFingerprint: 'fp-sqlite-1',
          tables: [{ name: 'visits', kind: 'table' }],
        },
        {
          id: 'idx-duckdb',
          indexPath: '.phytory/index/cohort.duckdb',
          engine: 'duckdb',
          indexFingerprint: 'fp-duckdb-1',
          tables: [{ name: 'visits', kind: 'table' }],
        },
      ],
    }),
    'utf8',
  )

  const handler = createWorkspaceReportsHandler(makeCtx({ workspaces: { wsQ: { id: 'wsQ', path: wsDir } } }))

  for (const idxId of ['idx-sqlite', 'idx-duckdb']) {
    const excluded = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/data-slice', {
      workspaceId: 'wsQ',
      analysisIndexId: idxId,
      table: 'visits',
      filterColumn: 'cohort',
      filterValue: 'A',
      excludeSemanticMissing: true,
    }))
    assert.equal(excluded.status, 200, `${idxId} failed: ${JSON.stringify(excluded.json)}`)
    const validScores = excluded.json.rows.map((r) => r.score).filter((v) => v !== null)
    assert.deepEqual(validScores.sort((a, b) => a - b), [20, 30], `${idxId} must mask sentinel codes to null`)

    const included = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/data-slice', {
      workspaceId: 'wsQ',
      analysisIndexId: idxId,
      table: 'visits',
      filterColumn: 'cohort',
      filterValue: 'A',
      excludeSemanticMissing: false,
    }))
    assert.equal(included.status, 200)
    const rawScores = included.json.rows.map((r) => r.score).filter((v) => v !== null)
    assert.equal(rawScores.length, 5, `${idxId} must include all sentinel codes when excludeSemanticMissing=false`)
  }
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

test('POST /save-view persists .phytory/views/<viewId>.json under realpath/slug confinement and GET /list loads saved views without preset kind', async (t) => {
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
  assert.equal(listRes.json.savedViews.count, 2)
  const loadedCard = listRes.json.cards.find((c) => c.id === 'cohort-overview')
  assert.ok(loadedCard)
  assert.equal(loadedCard.viewId, 'cohort-overview')
  assert.equal(loadedCard.kind, 'saved_view')
  assert.equal(loadedCard.badge, '已保存视图')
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
})

test('POST /save-view migrates sandbox micro-app artifact (__session__:<sessionId>) into concrete workspace on explicit save while keeping external dir clean beforehand (#297)', async (t) => {
  const { createGenerativeArtifactsService } = await import('./generative-artifacts.mjs')
  const rootDir = await mkdtemp(join(tmpdir(), 'phytory-views-migrate-'))
  t.after(() => rm(rootDir, { recursive: true, force: true }))

  const stateDir = join(rootDir, 'state')
  const extDir = join(rootDir, 'external-repo')
  await mkdir(stateDir, { recursive: true })
  await mkdir(extDir, { recursive: true })
  await writeFile(join(extDir, 'main.py'), 'print("hello")\n', 'utf8')

  const ctx = makeCtx({ workspaces: { wsExt: { id: 'wsExt', path: extDir } } })
  const artifactsService = createGenerativeArtifactsService(ctx, { stateDir })
  t.after(() => artifactsService.dispose())
  const handler = createWorkspaceReportsHandler(ctx, {
    dshHome: join(rootDir, 'dsh'),
    generativeArtifactsService: artifactsService,
  })

  // Author micro-app in per-session sandbox
  const ensured = await artifactsService.ensureSessionSandboxRoot('sess-ext-save-1')
  const artDir = join(ensured.sandboxRoot, '.phytory', 'artifacts', 'phase-map')
  await mkdir(artDir, { recursive: true })
  await writeFile(
    join(artDir, 'index.html'),
    '<!doctype html><html><head><title>相图探索器</title></head><body><canvas id="pm"></canvas></body></html>',
    'utf8',
  )
  await writeFile(join(artDir, 'app.js'), 'console.log("phase");\n', 'utf8')

  // Before explicit save: GET /list reads cleanly and leaves external dir untouched
  const beforeList = await callHandler(handler, mockReq('GET', '/thoughtdag/api/workbench/reports/list?workspaceId=wsExt'))
  assert.equal(beforeList.status, 200)
  const { readdir } = await import('node:fs/promises')
  assert.deepEqual(await readdir(extDir), ['main.py'], 'Zero files or .phytory/ created before explicit save')

  // Explicit save with sourceScopeId migrates sandbox files & writes .phytory/views/phase-map-view.json
  const saved = await callHandler(handler, mockReq('POST', '/thoughtdag/api/workbench/reports/save-view', {
    workspaceId: 'wsExt',
    viewId: 'phase-map-view',
    confirmed: true,
    sourceScopeId: '__session__:sess-ext-save-1',
    view: {
      kind: 'generative_artifact',
      artifactId: 'phase-map',
      title: '相图探索器',
      description: '从会话沙箱迁移保存的交互微应用',
    },
  }))
  assert.equal(saved.status, 201, JSON.stringify(saved.json))
  assert.equal(saved.json.ok, true)
  assert.equal(saved.json.relativePath, '.phytory/views/phase-map-view.json')
  assert.equal(
    await readFile(join(extDir, '.phytory', 'artifacts', 'phase-map', 'app.js'), 'utf8'),
    'console.log("phase");\n',
  )

  const afterList = await callHandler(handler, mockReq('GET', '/thoughtdag/api/workbench/reports/list?workspaceId=wsExt'))
  assert.equal(afterList.status, 200)
  assert.deepEqual(afterList.json.warnings, [])
  const hydrated = afterList.json.cards.find((c) => c.id === 'phase-map-view')
  assert.ok(hydrated)
  assert.equal(hydrated.status, 'ready')
  assert.equal(hydrated.isolatedPanelUrl, '/workspace-assets/wsExt/.phytory/artifacts/phase-map/index.html?rev=1')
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
