import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { DELIVERY_BRIEF_SCHEMA_VERSION } from '../../packages/workbench-protocols/src/phytory-review-delivery-contract.mjs'
import { apply as applyWorkbenchPlugin } from './index.mjs'
import { readPersistedIndexRevision } from './phytory-index.mjs'
import { registerPhytoryDiagnosticsTool } from './phytory-diagnostics.mjs'
import { registerPhytoryDomainDocs } from './phytory-domain-docs.mjs'
import { registerPhytoryExecution } from './phytory-execution.mjs'
import { registerPhytoryHandoff } from './phytory-handoff.mjs'
import { registerPaperDraftGate } from './phytory-paper-draft-gate.mjs'
import { registerPhytoryRetro } from './phytory-retro.mjs'
import { registerPhytoryReviewDelivery } from './phytory-review-delivery.mjs'
import { registerPhytorySpecTickets } from './phytory-spec-tickets.mjs'
import { createWorkItem, initPhytoryWorkspace } from './phytory-store.mjs'
import { registerPhytoryTriage } from './phytory-triage.mjs'
import { registerPhytoryWayfinder } from './phytory-wayfinder.mjs'
import { registerPhytoryWizard } from './phytory-wizard.mjs'
import { registerPhytoryWork } from './phytory-work.mjs'
import { createPhytoryWorkspaceHub } from './phytory-workspace-hub.mjs'
import { createSubagentQueueCoordinator } from './subagents.mjs'
import {
  createInMemoryHost,
  createWorkspaceCtx,
  makeFetchReq,
  registerLifoAfter,
  withTempWorkspace,
} from './test-host.mjs'
import { createWorkspaceReportsHandler } from './workspace-reports.mjs'

const CONNECTION_FETCH_SEGMENT_RE = /^[A-Za-z0-9_$.-]+$/

/**
 * Create a realistic host harness supporting:
 * - `webServer.register` with configurable matching mode (`first-match-wins` to expose
 *   any prefix-shadowing bugs, or `longest-prefix` matching real `@deepseek-ai/dsh-host-webserver`),
 * - `connection.fetch.register` enforcing `@deepseek-ai/dsh-client-connection`'s strict
 *   exact `/api/<segment>` validation and duplicate-path rejection,
 * - `tools.register` capturing all registered `dsh` tool definitions,
 * - `effect` collecting disposers in Cordis lifecycle order.
 */
function createFullHostHarness(workspaces, { webServerMode = 'first-match-wins' } = {}) {
  const webRoutes = []
  const fetchRoutes = new Map()
  const registeredTools = new Map()
  const effectDisposers = []

  const matchWebRoute = (pathname) => {
    const exact = webRoutes.find(r => r.kind === 'exact' && r.path === pathname)
    if (exact) return exact
    if (webServerMode === 'first-match-wins') {
      return webRoutes.find(
        r => r.kind === 'prefix' && (pathname === r.path || pathname.startsWith(`${r.path}/`)),
      ) ?? null
    }
    let best = null
    for (const r of webRoutes) {
      if (r.kind !== 'prefix') continue
      if (pathname !== r.path && !pathname.startsWith(`${r.path}/`)) continue
      if (!best || r.path.length > best.path.length) best = r
    }
    return best
  }

  const dispatchWeb = async (req, res) => {
    const pathname = new URL(req.url ?? '/', 'http://localhost').pathname
    const matched = matchWebRoute(pathname)
    if (!matched) {
      res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ error: 'no webServer route matched' }))
      return
    }
    await matched.handler(req, res)
  }

  const connection = {
    fetch: {
      register(route) {
        if (!route?.path?.startsWith('/api/')) {
          throw new Error(`connection: invalid exact Fetch route ${JSON.stringify(route?.path)}`)
        }
        const segments = route.path.slice('/api/'.length).split('/')
        if (segments.some(seg => !seg || seg === '.' || seg === '..' || !CONNECTION_FETCH_SEGMENT_RE.test(seg))) {
          throw new Error(`connection: invalid exact Fetch route ${JSON.stringify(route.path)}`)
        }
        if (!Array.isArray(route.methods) || route.methods.length === 0) {
          throw new Error(`connection: exact Fetch route ${JSON.stringify(route.path)} declares no methods`)
        }
        if (new Set(route.methods).size !== route.methods.length) {
          throw new Error(`connection: exact Fetch route ${JSON.stringify(route.path)} repeats a method`)
        }
        if (fetchRoutes.has(route.path)) {
          throw new Error(`connection: exact Fetch route ${JSON.stringify(route.path)} is already registered`)
        }
        fetchRoutes.set(route.path, route)
        return () => fetchRoutes.delete(route.path)
      },
    },
  }

  const ctx = createWorkspaceCtx(workspaces, {
    webServer: {
      register(route) {
        if (webRoutes.some(r => r.kind === route.kind && r.path === route.path)) {
          throw new Error(`webserver: duplicate ${route.kind} route "${route.path}"`)
        }
        webRoutes.push(route)
        return () => {
          const idx = webRoutes.indexOf(route)
          if (idx >= 0) webRoutes.splice(idx, 1)
        }
      },
    },
    connection,
    tools: {
      register(def) {
        registeredTools.set(def.name, def)
        return () => registeredTools.delete(def.name)
      },
    },
    effect(mount) {
      const dispose = mount()
      if (typeof dispose === 'function') effectDisposers.push(dispose)
      return dispose
    },
    inject(deps, cb) {
      if (deps.includes('connection')) {
        cb({
          connection,
          get: name => (name === 'connection' ? connection : undefined),
          effect: fn => fn(),
        })
      }
    },
  })

  const host = createInMemoryHost(dispatchWeb, {
    dispose: async () => {
      for (const fn of [...effectDisposers].reverse()) {
        try {
          await fn()
        } catch {
          // Best-effort test cleanup
        }
      }
      effectDisposers.length = 0
    },
  })

  const callConnectionFetch = async (path, { method = 'GET', body, headers = {} } = {}) => {
    const pathname = new URL(path, 'http://127.0.0.1:3080').pathname
    const route = fetchRoutes.get(pathname)
    assert.ok(route, `expected exact connection.fetch route for ${pathname}`)
    assert.ok(route.methods.includes(method), `expected ${pathname} to allow ${method}, got ${route.methods.join(',')}`)
    const response = await route.fetch(makeFetchReq(method, path, body, headers))
    return {
      status: response.status,
      headers: response.headers,
      json: response.headers.get('content-type')?.includes('application/json') ? await response.json() : null,
      response,
    }
  }

  return {
    ctx,
    host,
    webRoutes,
    fetchRoutes,
    registeredTools,
    callConnectionFetch,
    close: () => host.close(),
  }
}

function makeSampleDeliveryBriefPayload(slug, targetId = 'SL-HUB') {
  return {
    schema_version: DELIVERY_BRIEF_SCHEMA_VERSION,
    slug,
    title: `交付摘要 ${slug}`,
    target_kind: 'slice',
    target_id: targetId,
    domain_mode: 'engineering',
    summary: {
      view_kind: 'diff',
      headline: '统一真源枢纽端到端交付验证',
      content: '+ hub synchronized',
      key_points: ['SQLite 单调 revision 递增', 'SSE 实时广播'],
    },
    evidence: {
      grade_s: [],
      grade_a: [{ id: 'a1', label: 'hub test', detail: 'pass' }],
      pointers: [],
    },
    merge_danger: {
      door_type: 'two-way',
      rationale: '仅作用于工作区产物目录',
      rollback_plan: '回退交付摘要文档',
      blast_radius: {
        scope: 'engineering',
        engineering_consumers: [],
        downstream_claims: [],
        downstream_charts: [],
        analysis_scripts: [],
        summary: '单文件可控影响',
      },
    },
    brake_status: { brake1: 'pass', brake2: 'pass', brake2_rounds: 1, paper_review_mode: 'off' },
    git_delivery: {
      is_git_repo: false,
      base_branch: null,
      integration_branch: null,
      slice_branch: null,
      head_sha: null,
      base_branch_untouched: true,
    },
  }
}

async function readSseUntil(sse, predicate, maxEvents = 8) {
  const seen = []
  for (let i = 0; i < maxEvents; i += 1) {
    const ev = await sse.readNextEvent(3000)
    seen.push(ev)
    if (predicate(ev)) return { event: ev, seen }
  }
  throw new Error(`Did not observe matching SSE event within ${maxEvents} events (saw revisions: ${seen.map(e => e?.snapshot?.revision).join(', ')})`)
}

test('cross-module HTTP routes & Wayfinder subagent completion maintain strictly monotonic revisions in SQLite and broadcast immediately over SSE', async (t) => {
  const wsDir = await withTempWorkspace(t, { prefix: 'phytory-hub-e2e-' })
  const wsId = 'ws-hub-e2e'
  const harness = createFullHostHarness([wsId, wsDir, 'Hub E2E WS'])
  const hub = createPhytoryWorkspaceHub(harness.ctx, { watcherDebounceMs: 40 })
  const coordinator = createSubagentQueueCoordinator({
    foregroundLimit: 2,
    backgroundLimit: 1,
    runner: async (job) => ({
      sessionId: `sub-${job.id}`,
      summary: `调研完成：${job.metadata?.ticketTitle ?? job.id}`,
      reportMarkdown: `# 调研结论\n\n已完成 ${job.metadata?.ticketTitle ?? job.id} 核验。\n`,
    }),
  })
  const sharedConfig = {
    mountPrefix: '/thoughtdag',
    phytoryHub: hub,
    coordinator,
    sliceExecutor: async ({ cwd }) => {
      await writeFile(join(cwd, 'slice-output.txt'), 'verified\n', 'utf8')
      return {
        ok: true,
        codeChecks: [{ id: 'seam', name: 'Seam', run: async () => ({ status: 'pass', summary: 'ok' }) }],
      }
    },
    standardsReviewer: async () => ({ status: 'pass', summary: 'Standards pass', findings: [] }),
    specReviewer: async () => ({ status: 'pass', summary: 'Spec pass', findings: [] }),
  }

  registerLifoAfter(t, async () => {
    await harness.close()
    coordinator.dispose()
    await hub.dispose()
  })

  // Mount Work FIRST (worst-case order!) and all sibling modules after it
  registerPhytoryWork(harness.ctx, sharedConfig)
  registerPhytoryTriage(harness.ctx, sharedConfig)
  registerPhytoryWayfinder(harness.ctx, sharedConfig)
  registerPhytorySpecTickets(harness.ctx, sharedConfig)
  registerPhytoryExecution(harness.ctx, sharedConfig)
  registerPhytoryReviewDelivery(harness.ctx, sharedConfig)

  // 1. Init workspace
  const initRes = await harness.host.post('/thoughtdag/api/phytory/init', { workspaceId: wsId })
  assert.equal(initRes.status, 200)
  let lastRev = initRes.json.revision
  assert.equal(lastRev, 1)
  assert.equal(readPersistedIndexRevision(wsDir), lastRev)

  // Open SSE stream
  const sse = await harness.host.openSse(`/thoughtdag/api/phytory/events?workspaceId=${wsId}`)
  registerLifoAfter(t, () => sse.close())
  const initialSse = await sse.readNextEvent()
  assert.equal(initialSse.type, 'snapshot')
  assert.equal(initialSse.snapshot.revision, lastRev)

  const assertMonotonic = async (responseSnapshot, description) => {
    assert.ok(responseSnapshot, `${description}: missing snapshot`)
    assert.ok(
      responseSnapshot.revision > lastRev,
      `${description}: expected revision > ${lastRev}, got ${responseSnapshot.revision}`,
    )
    const sqliteRev = readPersistedIndexRevision(wsDir)
    assert.ok(
      sqliteRev >= responseSnapshot.revision,
      `${description}: SQLite revision (${sqliteRev}) must match/lead snapshot revision (${responseSnapshot.revision})`,
    )
    const { event } = await readSseUntil(sse, ev => ev.type === 'snapshot' && ev.snapshot.revision >= responseSnapshot.revision)
    assert.ok(event.snapshot.revision >= responseSnapshot.revision)
    lastRev = event.snapshot.revision
  }

  // 2. Triage intake + finalize
  const triageIntake = await harness.host.post('/thoughtdag/api/phytory-triage/intake', {
    workspaceId: wsId,
    title: '统一真源修订号校验',
    category: 'enhancement',
  })
  assert.equal(triageIntake.status, 201)
  await assertMonotonic(triageIntake.json.snapshot, 'triage/intake')

  const triageFinalize = await harness.host.post('/thoughtdag/api/phytory-triage/finalize', {
    workspaceId: wsId,
    workItemId: triageIntake.json.item.id,
    state: 'ready-for-agent',
    category: 'enhancement',
  })
  assert.equal(triageFinalize.status, 200)
  await assertMonotonic(triageFinalize.json.snapshot, 'triage/finalize')

  // 3. Wayfinder effort with auto-dispatched research ticket + subagent completion broadcast
  const effortRes = await harness.host.post('/thoughtdag/api/phytory/wayfinder/efforts', {
    workspaceId: wsId,
    title: '真源枢纽探索地图',
    slug: 'hub-map',
    destination: '验证跨模块单调 revision 与 SSE 同步',
    fogItems: [{ id: 'fog-1', text: '补齐双通道路由测试' }],
    initialTickets: [{ title: '核查 SQLite WAL 写入顺序', decisionType: 'research' }],
    autoDispatch: true,
  })
  assert.equal(effortRes.status, 201)
  const researchTicketId = effortRes.json.tickets[0].id
  await assertMonotonic(effortRes.json.snapshot, 'wayfinder/efforts')

  // Wait for async Wayfinder subagent completion callback to automatically rebuild index & broadcast SSE!
  const { event: subagentEvent } = await readSseUntil(
    sse,
    ev => ev.type === 'snapshot'
      && ev.snapshot.revision > lastRev
      && ev.snapshot.workItems.some(w => w.id === researchTicketId && w.state === 'resolved'),
    10,
  )
  assert.ok(subagentEvent.snapshot.revision > lastRev)
  lastRev = subagentEvent.snapshot.revision
  assert.equal(readPersistedIndexRevision(wsDir), lastRev)

  // 4. Spec-Tickets draft -> lock -> commit slices
  const draftRes = await harness.host.post('/thoughtdag/api/phytory/spec-tickets/specs/draft', {
    workspaceId: wsId,
    sourceMode: 'map',
    effortIdOrSlug: effortRes.json.effort.id,
    allowPartial: true,
    title: '统一真源规格',
    slug: 'hub-spec',
  })
  assert.equal(draftRes.status, 201)
  await assertMonotonic(draftRes.json.snapshot, 'spec-tickets/draft')

  const specId = draftRes.json.spec.id
  const lockRes = await harness.host.post(`/thoughtdag/api/phytory/spec-tickets/specs/${encodeURIComponent(specId)}/lock`, {
    workspaceId: wsId,
    verificationSeam: '通过端到端宿主路由与 SSE 验证所有模块共享同一真源枢纽。',
  })
  assert.equal(lockRes.status, 200)
  await assertMonotonic(lockRes.json.snapshot, 'spec-tickets/lock')

  const commitRes = await harness.host.post(`/thoughtdag/api/phytory/spec-tickets/specs/${encodeURIComponent(specId)}/tickets/commit`, {
    workspaceId: wsId,
    quizConfirmed: true,
    planMode: 'vertical',
    slices: [
      { draftKey: 's1', title: '枢纽垂直切片', delivery: '写出产物并通过刹车 1', slicePattern: 'vertical', blockedByDraftKeys: [] },
    ],
  })
  assert.equal(commitRes.status, 201)
  const sliceId = commitRes.json.slices[0].id
  await assertMonotonic(commitRes.json.snapshot, 'spec-tickets/commit')

  // 5. Execution single-slice start
  const execRes = await harness.host.post(`/thoughtdag/api/phytory/execution/slice/${encodeURIComponent(sliceId)}/start`, {
    workspaceId: wsId,
  })
  assert.equal(execRes.status, 201)
  await assertMonotonic(execRes.json.snapshot, 'execution/slice/start')

  // 6. Review-Delivery brief emit + brake3 signoff
  const emitRes = await harness.host.post('/thoughtdag/api/phytory/review-delivery/brief/emit', {
    workspaceId: wsId,
    payload: makeSampleDeliveryBriefPayload('hub-delivery', sliceId),
  })
  assert.equal(emitRes.status, 201)
  await assertMonotonic(emitRes.json.snapshot, 'review-delivery/brief/emit')

  const signoffRes = await harness.host.post('/thoughtdag/api/phytory/review-delivery/brake3/signoff', {
    workspaceId: wsId,
    slug: 'hub-delivery',
    runId: execRes.json.run.runId,
    targetKind: 'slice',
    targetId: sliceId,
    action: 'signoff_non_git',
  })
  assert.equal(signoffRes.status, 200)
  await assertMonotonic(signoffRes.json.snapshot, 'review-delivery/brake3/signoff')

  assert.ok(lastRev >= 10, `expected >= 10 monotonic revisions across lifecycle, got ${lastRev}`)
  assert.equal(readPersistedIndexRevision(wsDir), lastRev)
})

test('all 5 dsh tools propagate SQLite index revision and SSE snapshots with unified workspace resolution (including cwd-only reverse lookup)', async (t) => {
  const wsDir = await withTempWorkspace(t, { prefix: 'phytory-hub-tools-' })
  await initPhytoryWorkspace(wsDir)
  const wsId = 'ws-hub-tools'
  const harness = createFullHostHarness([wsId, wsDir, 'Tools WS'])
  const hub = createPhytoryWorkspaceHub(harness.ctx, { watcherDebounceMs: 40 })
  const sharedConfig = { mountPrefix: '/thoughtdag', phytoryHub: hub }

  registerLifoAfter(t, async () => {
    await harness.close()
    await hub.dispose()
  })

  registerPhytoryWork(harness.ctx, sharedConfig)
  registerPhytoryTriage(harness.ctx, sharedConfig)
  registerPhytoryDiagnosticsTool(harness.ctx, sharedConfig)
  registerPhytoryReviewDelivery(harness.ctx, sharedConfig)
  registerPhytoryRetro(harness.ctx, sharedConfig)

  // Seed one triage item to finalize & transition via tools
  const seededTriage = await createWorkItem(wsDir, {
    kind: 'triage',
    title: '工具流接诊线索',
    state: 'needs-triage',
  })

  // Open SSE stream
  const sse = await harness.host.openSse(`/thoughtdag/api/phytory/events?workspaceId=${wsId}`)
  registerLifoAfter(t, () => sse.close())
  const initEv = await sse.readNextEvent()
  let lastRev = initEv.snapshot.revision

  const assertToolSync = async (predicate, label) => {
    const expectedRev = hub.getWorkspaceRevision(wsId)
    assert.ok(expectedRev > lastRev, `${label}: expected hub revision > ${lastRev}, got ${expectedRev}`)
    assert.equal(readPersistedIndexRevision(wsDir), expectedRev, `${label}: SQLite revision must match hub revision`)
    const { event } = await readSseUntil(
      sse,
      ev => ev.type === 'snapshot' && ev.snapshot.revision >= expectedRev && predicate(ev),
    )
    assert.equal(event.snapshot.revision, expectedRev, `${label}: SSE must deliver exact post-mutation revision`)
    lastRev = event.snapshot.revision
  }

  // 1. `phytory_triage_finalize` using ONLY `workspacePath` (reverse-matched to `ws-hub-tools`)
  const finalizeTool = harness.registeredTools.get('phytory_triage_finalize')
  assert.ok(finalizeTool)
  await finalizeTool.execute({
    workspacePath: wsDir,
    workItemId: seededTriage.id,
    state: 'ready-for-agent',
    category: 'bug',
  })
  await assertToolSync(
    ev => ev.snapshot.workItems.some(w => w.id === seededTriage.id && w.state === 'ready-for-agent'),
    'phytory_triage_finalize',
  )

  // 2. `phytory_triage_transition` -> creates diagnostic work item & updates index + SSE
  const transitionTool = harness.registeredTools.get('phytory_triage_transition')
  assert.ok(transitionTool)
  const transRes = await transitionTool.execute({
    workspaceId: wsId,
    workItemId: seededTriage.id,
    target: 'diagnosing-bugs',
  })
  assert.ok(transRes.createdItem?.id)
  await assertToolSync(
    ev => ev.snapshot.workItems.some(w => w.id === transRes.createdItem.id),
    'phytory_triage_transition',
  )

  // 3. `record_diagnostic_step` -> creates diagnostic loop & updates index + SSE
  const diagTool = harness.registeredTools.get('record_diagnostic_step')
  assert.ok(diagTool)
  const diagRes = await diagTool.execute({
    workspaceId: wsId,
    action: 'create',
    title: '工具创建故障诊断环',
  })
  assert.equal(diagRes.ok, true)
  await assertToolSync(
    ev => ev.snapshot.workItems.some(w => w.id === diagRes.item.id),
    'record_diagnostic_step',
  )

  // 4. `emit_delivery_brief` invoked with ONLY `{ cwd: wsDir }` (no workspaceId in tool schema!)
  const briefTool = harness.registeredTools.get('emit_delivery_brief')
  assert.ok(briefTool)
  const briefRes = await briefTool.execute(makeSampleDeliveryBriefPayload('tool-cwd-brief'), { cwd: wsDir })
  assert.equal(briefRes.artifactPath, '.phytory/artifacts/deliveries/tool-cwd-brief.md')
  await assertToolSync(
    ev => ev.snapshot.artifacts.some(a => a.relativePath === '.phytory/artifacts/deliveries/tool-cwd-brief.md'),
    'emit_delivery_brief',
  )

  // 5. `phytory_retro_propose` -> persists retro artifact & updates index + SSE
  const retroTool = harness.registeredTools.get('phytory_retro_propose')
  assert.ok(retroTool)
  const retroRes = await retroTool.execute({
    workspaceId: wsId,
    slug: 'tool-retro-sync',
    title: '工具复盘实时同步验证',
  })
  await assertToolSync(
    ev => ev.snapshot.artifacts.some(a => a.relativePath === retroRes.artifactPath),
    'phytory_retro_propose',
  )
})

test('hub deduplicates self-triggered fs.watch debounce ticks while still broadcasting genuine external disk edits', async (t) => {
  const wsDir = await withTempWorkspace(t, { prefix: 'phytory-hub-dedupe-' })
  await initPhytoryWorkspace(wsDir)
  const wsId = 'ws-dedupe'
  const harness = createFullHostHarness([wsId, wsDir, 'Dedupe WS'])
  const hub = createPhytoryWorkspaceHub(harness.ctx, { watcherDebounceMs: 35 })

  registerLifoAfter(t, async () => {
    await harness.close()
    await hub.dispose()
  })

  registerPhytoryWork(harness.ctx, { mountPrefix: '/thoughtdag', phytoryHub: hub })

  const sse = await harness.host.openSse(`/thoughtdag/api/phytory/events?workspaceId=${wsId}`)
  registerLifoAfter(t, () => sse.close())
  const initEv = await sse.readNextEvent()
  const revAfterInit = initEv.snapshot.revision

  // Perform a host mutation -> immediately broadcasts revAfterInit + 1
  const createRes = await harness.host.post('/thoughtdag/api/phytory/work-items', {
    workspaceId: wsId,
    kind: 'triage',
    title: '自触发防抖去重测试项',
  })
  assert.equal(createRes.status, 201)
  const revAfterHostWrite = createRes.json.snapshot.revision
  assert.equal(revAfterHostWrite, revAfterInit + 1)

  const immediateEv = await sse.readNextEvent(1500)
  assert.equal(immediateEv.snapshot.revision, revAfterHostWrite)

  // Wait well past watcherDebounceMs (35ms) — self-triggered fs.watch tick MUST be deduplicated!
  await assert.rejects(
    () => sse.readNextEvent(220),
    /SSE (timeout|event deadline exceeded)/,
    'self-triggered fs.watch debounce tick must NOT emit a duplicate SSE snapshot',
  )
  assert.equal(hub.getWorkspaceRevision(wsId), revAfterHostWrite)

  // Now perform a genuine external file write directly to disk -> watcher MUST broadcast revAfterHostWrite + 1!
  await writeFile(
    join(wsDir, '.phytory', 'work', 'triage', '99-external-edit.md'),
    '---\nid: tri-ext001\nschema_version: 1\nkind: triage\ntitle: External Editor Item\nstate: needs-triage\n---\n\nEdited outside host.\n',
    'utf8',
  )
  const extEv = (await readSseUntil(
    sse,
    ev => ev.snapshot.workItems.some(w => w.id === 'tri-ext001'),
    4,
  )).event
  assert.equal(extEv.snapshot.revision, revAfterHostWrite + 1)
  assert.equal(readPersistedIndexRevision(wsDir), revAfterHostWrite + 1)
})

test('order-independent route registration routes all 11 phytory namespaces cleanly regardless of whether registerPhytoryWork is first or last', async (t) => {
  const wsDir = await withTempWorkspace(t, { prefix: 'phytory-hub-order-' })
  await initPhytoryWorkspace(wsDir)
  const wsId = 'ws-order'

  const registrars = [
    ['work', registerPhytoryWork],
    ['paper-draft-gate', registerPaperDraftGate],
    ['wizards', registerPhytoryWizard],
    ['domain-docs', registerPhytoryDomainDocs],
    ['wayfinder', registerPhytoryWayfinder],
    ['spec-tickets', registerPhytorySpecTickets],
    ['execution', registerPhytoryExecution],
    ['review-delivery', registerPhytoryReviewDelivery],
    ['triage', registerPhytoryTriage],
    ['retro', registerPhytoryRetro],
    ['handoff', registerPhytoryHandoff],
  ]

  for (const [label, orderedRegistrars] of [
    ['registerPhytoryWork FIRST on first-match-wins webServer', registrars],
    ['registerPhytoryWork LAST on first-match-wins webServer', [...registrars].reverse()],
  ]) {
    await t.test(label, async () => {
      const harness = createFullHostHarness([wsId, wsDir, 'Order WS'], { webServerMode: 'first-match-wins' })
      const hub = createPhytoryWorkspaceHub(harness.ctx, { watcherDebounceMs: 40 })
      const cfg = { mountPrefix: '/thoughtdag', phytoryHub: hub }
      try {
        for (const [, fn] of orderedRegistrars) {
          fn(harness.ctx, cfg)
        }

        // Single unified `/thoughtdag/api/phytory` prefix on webServer + 3 sibling prefixes (triage, retro, handoff)
        const webPaths = harness.webRoutes.map(r => r.path).sort()
        assert.deepEqual(webPaths, [
          '/thoughtdag/api/phytory',
          '/thoughtdag/api/phytory-handoff',
          '/thoughtdag/api/phytory-retro',
          '/thoughtdag/api/phytory-triage',
        ])

        // Probe EVERY single namespace over webServer (Node transport)
        assert.equal((await harness.host.get(`/thoughtdag/api/phytory/status?workspaceId=${wsId}`)).status, 200)
        assert.equal((await harness.host.get(`/thoughtdag/api/phytory/snapshot?workspaceId=${wsId}`)).status, 200)
        assert.equal((await harness.host.get(`/thoughtdag/api/phytory/wizards?workspaceId=${wsId}`)).status, 200)
        assert.equal((await harness.host.get(`/thoughtdag/api/phytory/domain-docs?workspaceId=${wsId}`)).status, 200)
        assert.equal((await harness.host.get('/thoughtdag/api/phytory/wayfinder/jobs')).status, 200)
        assert.equal(
          (await harness.host.post('/thoughtdag/api/phytory/spec-tickets/inspect-effort', { workspaceId: wsId, effortIdOrSlug: 'missing' })).status,
          404,
        )
        assert.equal((await harness.host.get(`/thoughtdag/api/phytory/execution/runs?workspaceId=${wsId}`)).status, 200)
        assert.equal((await harness.host.get(`/thoughtdag/api/phytory/review-delivery/status?workspaceId=${wsId}`)).status, 200)
        const gateRes = await harness.host.post('/thoughtdag/api/phytory/paper-draft-gate', {
          workspaceId: wsId,
          upstreamSources: [{ kind: 'evidence-record', recordId: 'ev-order', citable: true }],
        })
        assert.equal(gateRes.status, 200)
        assert.equal(gateRes.json.gate.allowed, true)
        assert.equal((await harness.host.post('/thoughtdag/api/phytory-triage/analyze', { workspaceId: wsId, title: 'check order' })).status, 200)
        assert.equal((await harness.host.get(`/thoughtdag/api/phytory-retro/list?workspaceId=${wsId}`)).status, 200)
        assert.equal((await harness.host.get(`/thoughtdag/api/phytory-handoff/list?workspaceId=${wsId}`)).status, 200)

        // Probe exact static routes over `ctx.connection.fetch` (Fetch transport)
        assert.equal((await harness.callConnectionFetch(`/api/phytory/status?workspaceId=${wsId}`)).status, 200)
        assert.equal((await harness.callConnectionFetch(`/api/phytory/wizards?workspaceId=${wsId}`)).status, 200)
        assert.equal((await harness.callConnectionFetch(`/api/phytory/domain-docs?workspaceId=${wsId}`)).status, 200)
        assert.equal((await harness.callConnectionFetch('/api/phytory/wayfinder/jobs')).status, 200)
        assert.equal((await harness.callConnectionFetch(`/api/phytory/execution/runs?workspaceId=${wsId}`)).status, 200)
        assert.equal((await harness.callConnectionFetch(`/api/phytory/review-delivery/status?workspaceId=${wsId}`)).status, 200)
        const gateFetch = await harness.callConnectionFetch('/api/phytory/paper-draft-gate', {
          method: 'POST',
          body: { workspaceId: wsId, upstreamSources: [{ kind: 'evidence-record', recordId: 'ev-fetch', citable: true }] },
        })
        assert.equal(gateFetch.status, 200)
        assert.equal(gateFetch.json.gate.allowed, true)
        assert.equal((await harness.callConnectionFetch(`/api/phytory-retro/list?workspaceId=${wsId}`)).status, 200)
        assert.equal((await harness.callConnectionFetch(`/api/phytory-handoff/list?workspaceId=${wsId}`)).status, 200)
      } finally {
        await harness.close()
        await hub.dispose()
      }
    })
  }
})

test('workspace-reports /list omits retired workspace_progress card and hub read-only snapshot stays non-mutating (ADR-0039)', async (t) => {
  const wsDir = await withTempWorkspace(t, { prefix: 'phytory-hub-reports-' })
  await initPhytoryWorkspace(wsDir)
  const wsId = 'ws-reports-hub'
  const harness = createFullHostHarness([wsId, wsDir, 'Reports Hub WS'])
  const hub = createPhytoryWorkspaceHub(harness.ctx)

  registerLifoAfter(t, async () => {
    await harness.close()
    await hub.dispose()
  })

  registerPhytoryWork(harness.ctx, { mountPrefix: '/thoughtdag', phytoryHub: hub })
  const created = await harness.host.post('/thoughtdag/api/phytory/work-items', {
    workspaceId: wsId,
    kind: 'triage',
    title: '探索舞台不自动注入进度卡测试',
  })
  assert.equal(created.status, 201)
  const revBefore = hub.getWorkspaceRevision(wsId)

  const reportsHandler = createWorkspaceReportsHandler(harness.ctx, {
    mountPrefix: '/thoughtdag',
    phytoryHub: hub,
  })
  const reportsHost = createInMemoryHost(reportsHandler)
  const listRes = await reportsHost.get(`/thoughtdag/api/workbench/reports/list?workspaceId=${wsId}`)
  assert.equal(listRes.status, 200)
  assert.equal(listRes.json.cards.some((c) => c.kind === 'workspace_progress' || c.id === 'workspace-progress'), false)

  const snapshot = await hub.getReadOnlySnapshot(wsId, wsDir)
  assert.equal(snapshot.workItems.length, 1)
  assert.equal(hub.getWorkspaceRevision(wsId), revBefore, 'read-only snapshot must not bump workspace revision')
})

test('Fetch-transport SSE (ctx.connection.fetch /api/phytory/events) streams initial snapshot and live hub mutations cleanly', async (t) => {
  const wsDir = await withTempWorkspace(t, { prefix: 'phytory-hub-fetch-sse-' })
  await initPhytoryWorkspace(wsDir)
  const wsId = 'ws-fetch-sse'
  const harness = createFullHostHarness([wsId, wsDir, 'Fetch SSE WS'])
  const hub = createPhytoryWorkspaceHub(harness.ctx, { watcherDebounceMs: 40 })

  registerLifoAfter(t, async () => {
    await harness.close()
    await hub.dispose()
  })

  registerPhytoryWork(harness.ctx, { mountPrefix: '/thoughtdag', phytoryHub: hub })

  const eventsRoute = harness.fetchRoutes.get('/api/phytory/events')
  assert.ok(eventsRoute, 'expected /api/phytory/events registered on connection.fetch')
  const ac = new AbortController()
  const fetchReq = new Request(`http://127.0.0.1:3080/api/phytory/events?workspaceId=${wsId}`, {
    method: 'GET',
    signal: ac.signal,
  })
  const res = await eventsRoute.fetch(fetchReq)
  assert.equal(res.status, 200)
  assert.match(res.headers.get('content-type') ?? '', /text\/event-stream/)

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buf = ''
  const nextFetchSseEvent = async () => {
    while (true) {
      const idx = buf.indexOf('\n\n')
      if (idx !== -1) {
        const frame = buf.slice(0, idx)
        buf = buf.slice(idx + 2)
        const dataLine = frame.split('\n').find(line => line.startsWith('data: '))
        if (dataLine) return JSON.parse(dataLine.slice(6))
        continue
      }
      const { value, done } = await reader.read()
      assert.equal(done, false, 'Fetch SSE stream closed unexpectedly')
      buf += decoder.decode(value, { stream: true })
    }
  }

  try {
    const first = await nextFetchSseEvent()
    assert.equal(first.type, 'snapshot')
    const rev0 = first.snapshot.revision

    const createRes = await harness.host.post('/thoughtdag/api/phytory/work-items', {
      workspaceId: wsId,
      kind: 'triage',
      title: 'Fetch SSE 实时同步验证',
    })
    assert.equal(createRes.status, 201)

    const next = await nextFetchSseEvent()
    assert.equal(next.type, 'snapshot')
    assert.equal(next.snapshot.revision, rev0 + 1)
    assert.ok(next.snapshot.workItems.some(w => w.title === 'Fetch SSE 实时同步验证'))
  } finally {
    ac.abort()
    await reader.cancel().catch(() => {})
  }
})

test('workbench/dsh/index.mjs apply() mounts live paper-draft-gate and shares one phytoryHub across routes and tools', async (t) => {
  const wsDir = await withTempWorkspace(t, { prefix: 'phytory-plugin-apply-' })
  await initPhytoryWorkspace(wsDir)
  const wsId = 'ws-plugin-apply'
  const harness = createFullHostHarness([wsId, wsDir, 'Plugin Apply WS'], { webServerMode: 'longest-prefix' })

  // Supplement mock ctx with minimal hooks expected by sibling registrations in index.mjs
  Object.assign(harness.ctx, {
    sessions: { list: () => [] },
    on: () => () => {},
    logger: { info() {}, warn() {}, error() {} },
  })

  registerLifoAfter(t, async () => {
    await harness.close()
  })

  await applyWorkbenchPlugin(harness.ctx, { mountPrefix: '/thoughtdag' })

  // Verify paper-draft-gate is genuinely mounted on BOTH webServer and connection.fetch
  const gateNode = await harness.host.post('/thoughtdag/api/phytory/paper-draft-gate', {
    workspaceId: wsId,
    upstreamSources: [{ kind: 'evidence-record', recordId: 'ev-live', citable: true }],
  })
  assert.equal(gateNode.status, 200)
  assert.equal(gateNode.json.gate.allowed, true)

  const gateFetch = await harness.callConnectionFetch('/api/phytory/paper-draft-gate', {
    method: 'POST',
    body: {
      workspaceId: wsId,
      upstreamSources: [{ kind: 'web-result', url: 'https://example.com' }],
    },
  })
  assert.equal(gateFetch.status, 200)
  assert.equal(gateFetch.json.gate.allowed, false)

  // Verify single shared hub propagates a dsh tool write straight into SSE & SQLite
  const sse = await harness.host.openSse(`/thoughtdag/api/phytory/events?workspaceId=${wsId}`)
  registerLifoAfter(t, () => sse.close())
  const initEv = await sse.readNextEvent()
  const rev0 = initEv.snapshot.revision

  const diagTool = harness.registeredTools.get('record_diagnostic_step')
  assert.ok(diagTool, 'expected record_diagnostic_step registered by index.mjs')
  const diagRes = await diagTool.execute({
    workspaceId: wsId,
    action: 'create',
    title: '全插件启动共享枢纽联调',
  })
  assert.equal(diagRes.ok, true)

  const { event: liveEv } = await readSseUntil(
    sse,
    ev => ev.snapshot.revision > rev0 && ev.snapshot.workItems.some(w => w.id === diagRes.item.id),
  )
  assert.ok(liveEv.snapshot.revision > rev0)
  assert.equal(readPersistedIndexRevision(wsDir), liveEv.snapshot.revision)
})
