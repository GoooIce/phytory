import assert from 'node:assert/strict'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { createInMemoryHost } from './test-host.mjs'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { parseMarkdownFrontmatter } from '../../packages/workbench-protocols/src/frontmatter.mjs'
import {
  SPEC_TICKETS_API_BASE,
} from '../../packages/workbench-protocols/src/phytory-spec-tickets-contract.mjs'
import {
  commitTicketsTwoPhase,
  confirmSpecVerificationSeamAndLock,
  createDraftSpec,
  createPhytorySpecTicketsHandler,
  inspectSpecExecutionReadiness,
  prepareSpecFromEffort,
  previewTicketsDraftQuiz,
} from './phytory-spec-tickets.mjs'
import {
  initPhytoryWorkspace,
  scanPhytoryTruth,
  updateWorkItem,
} from './phytory-store.mjs'
import { createWayfinderEffort } from './phytory-wayfinder.mjs'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const SKILLS_ROOT = join(REPO_ROOT, '.dsh', 'skills')

async function createTempWorkspace() {
  const dir = await mkdtemp(join(tmpdir(), 'phytory-t40-'))
  await initPhytoryWorkspace(dir)
  return dir
}

async function seedEffortWithDecisions(wsDir) {
  const { effort, tickets } = await createWayfinderEffort(wsDir, {
    title: '单细胞批次校准探索',
    slug: 'batch-cal',
    destination: '产出单机可复现的 50 万细胞批次校准规格',
    fogItems: [{ id: 'fog-1', text: '多节点集群扩展策略' }],
    outOfScopeItems: [{ id: 'oos-1', text: '云端多租户计费' }],
    initialTickets: [
      {
        title: '确认批次校准误差口径',
        decisionType: 'grilling',
        body: '完整决策正文：采用 LISI >= 0.85 作为批次混合下限，且原始计数矩阵保持只读不变。',
      },
      {
        title: '调研 Harmony 内存峰值基线',
        decisionType: 'research',
        body: '需要实测 50 万细胞在单机 32 GB 内存下的峰值占用。',
      },
      {
        title: '确认离线缓存淘汰阈值',
        decisionType: 'grilling',
        body: '尚未收口：LRU 缓存上限待后续确认。',
      },
    ],
  })

  // Write real research report & resolve first two tickets, leaving the 3rd open
  const researchRelPath = '.phytory/work/efforts/batch-cal/research/harmony-baseline.md'
  const researchFullPath = join(wsDir, researchRelPath)
  await mkdir(dirname(researchFullPath), { recursive: true })
  await writeFile(
    researchFullPath,
    '---\ntitle: Harmony 峰值内存基线\n---\n\n实测 50 万细胞峰值内存 11.4 GB，单机 32 GB 可稳定运行。\n',
    'utf8',
  )

  const [grillingTicket, researchTicket, openTicket] = tickets
  await updateWorkItem(wsDir, grillingTicket.id, { state: 'resolved' })
  await updateWorkItem(wsDir, researchTicket.id, {
    state: 'resolved',
    researchPath: researchRelPath,
    body: `${researchTicket.body}\n\n## 结论\n\n实测单机 32 GB 安全通过。`,
  })
  await updateWorkItem(wsDir, effort.id, {
    decisionsSoFar: [
      {
        workItemId: grillingTicket.id,
        title: grillingTicket.title,
        decisionType: 'grilling',
        summary: 'LISI >= 0.85',
        resolvedAt: new Date().toISOString(),
      },
      {
        workItemId: researchTicket.id,
        title: researchTicket.title,
        decisionType: 'research',
        summary: '峰值 11.4 GB',
        researchPath: researchRelPath,
        resolvedAt: new Date().toISOString(),
      },
    ],
  })

  return { effort, grillingTicket, researchTicket, openTicket, researchRelPath }
}

test('Ticket #40 skills (.dsh/skills/to-spec & to-tickets) exist with valid user-only metadata and boundaries', () => {
  const specs = [
    {
      name: 'to-spec',
      mustMention: ['Decisions so far', 'Out of Scope', 'Verification Seam', 'locked', '已交接规格'],
    },
    {
      name: 'to-tickets',
      mustMention: ['Quiz', 'slice_pattern', 'expand', 'migrate', 'contract', 'blocked_by', 'claimed_by: null'],
    },
  ]
  for (const item of specs) {
    const p = join(SKILLS_ROOT, item.name, 'SKILL.md')
    assert.equal(existsSync(p), true, `Missing skill: ${p}`)
    assert.ok(statSync(p).size < 5120, `${item.name} SKILL.md exceeds 5120 bytes`)
    const raw = readFileSync(p, 'utf8')
    const parsed = parseMarkdownFrontmatter(raw)
    assert.equal(parsed.ok, true)
    assert.equal(parsed.frontmatter.name, item.name)
    assert.equal(parsed.frontmatter['disable-model-invocation'], true)
    assert.match(parsed.frontmatter.description, /[\u4e00-\u9fff]/)
    assert.match(parsed.frontmatter.description, /[A-Za-z]/)
    assert.ok(parsed.frontmatter.description.length <= 500)
    for (const token of item.mustMention) {
      assert.ok(parsed.body.includes(token), `${item.name} SKILL.md must document "${token}"`)
    }
    assert.doesNotMatch(raw, /\/ask-hl\b/i)
    assert.doesNotMatch(raw, /propose_canvas_drafts/i)
  }
})

test('/to-spec from Wayfinder map hard-blocks by default when open tickets exist, ingests full resolved content on explicit partial confirm, and keeps map open with handed_off_specs chip', async (t) => {
  const wsDir = await createTempWorkspace()
  t.after(() => rm(wsDir, { recursive: true, force: true }))

  const { effort, grillingTicket, researchTicket, openTicket, researchRelPath } = await seedEffortWithDecisions(wsDir)

  // Default: MUST hard-block with OPEN_DECISIONS_REMAIN and list open tickets
  await assert.rejects(
    () => prepareSpecFromEffort(wsDir, { effortIdOrSlug: effort.id, allowPartial: false }),
    (err) => {
      assert.equal(err.status, 409)
      assert.equal(err.code, 'OPEN_DECISIONS_REMAIN')
      assert.equal(err.details.openTickets.length, 1)
      assert.equal(err.details.openTickets[0].id, openTicket.id)
      return true
    },
  )

  // Explicit partial spec confirmation: ingests FULL decision bodies + full research report + records open ticket in Out of Scope
  const draftResult = await createDraftSpec(wsDir, {
    sourceMode: 'map',
    effortIdOrSlug: effort.id,
    allowPartial: true,
    title: '单细胞批次校准规格',
    slug: 'batch-cal-spec',
    verificationSeam: '通过宿主 HTTP 路由与临时工作区端到端验证批次校准结果与校验和。',
    prototypeExcerpts: [{ title: '增量进度原型', summary: '验证按批次上报进度与取消恢复。' }],
  })

  assert.equal(draftResult.spec.state, 'draft')
  assert.equal(draftResult.isPartialSpec, true)
  assert.equal(draftResult.ingestedDecisionCount, 2)
  assert.deepEqual(draftResult.ingestedResearchPaths, [researchRelPath])
  assert.equal(draftResult.spec.sourceEffortId, effort.id)
  assert.equal(draftResult.spec.sourceEffortSlug, effort.slug)

  const specDiskRaw = await readFile(join(wsDir, draftResult.spec.relativePath), 'utf8')
  // Full resolved decision ticket body (not just 1-line summary!)
  assert.match(specDiskRaw, /原始计数矩阵保持只读不变/)
  // Full research report content
  assert.match(specDiskRaw, /50 万细胞峰值内存 11\.4 GB/)
  // Prototype excerpt
  assert.match(specDiskRaw, /增量进度原型/)
  // Unresolved ticket recorded in Out of Scope
  assert.match(specDiskRaw, /## Out of Scope[\s\S]*确认离线缓存淘汰阈值/)
  assert.match(specDiskRaw, /## Out of Scope[\s\S]*多节点集群扩展策略/)

  // Source map MUST remain open and carry `handed_off_specs` pointer chip
  const truthAfterDraft = await scanPhytoryTruth(wsDir)
  const refreshedEffort = truthAfterDraft.workItems.find((w) => w.id === effort.id)
  assert.equal(refreshedEffort.state, 'open')
  assert.equal(refreshedEffort.handedOffSpecs.length, 1)
  assert.equal(refreshedEffort.handedOffSpecs[0].specId, draftResult.spec.id)
  assert.equal(refreshedEffort.handedOffSpecs[0].state, 'draft')

  // Single-round Verification Seam confirmation -> locks spec (`draft -> locked`) and updates effort chip
  const lockedResult = await confirmSpecVerificationSeamAndLock(wsDir, draftResult.spec.id, {
    verificationSeam: '在真实临时工作区通过宿主 HTTP 路由与 1440x900 Chrome CDP 验收校准端到端行为。',
    verificationNotes: '禁止使用私有内部状态断言。',
  })
  assert.equal(lockedResult.spec.state, 'locked')
  assert.equal(lockedResult.spec.verificationSeamConfirmed, true)
  assert.equal(lockedResult.spec.verificationSeamRounds, 1)
  assert.match(lockedResult.spec.body, /1440x900 Chrome CDP 验收校准端到端行为/)

  // Re-confirming an already locked spec must reject (single-round lock invariant)
  await assert.rejects(
    () => confirmSpecVerificationSeamAndLock(wsDir, draftResult.spec.id, {
      verificationSeam: '试图再次发起第二轮锁稿确认',
    }),
    (err) => err.status === 409 && err.code === 'SPEC_ALREADY_LOCKED',
  )

  const truthAfterLock = await scanPhytoryTruth(wsDir)
  const effortAfterLock = truthAfterLock.workItems.find((w) => w.id === effort.id)
  assert.equal(effortAfterLock.state, 'open', 'Source exploration map stays open after spec lock')
  assert.equal(effortAfterLock.handedOffSpecs[0].state, 'locked')
  assert.deepEqual(
    lockedResult.spec.sourceDecisionIds.sort(),
    [grillingTicket.id, researchTicket.id].sort(),
  )
})

test('/to-spec supports direct single-session /grill-with-docs entry with prototype excerpts and provenance node id', async (t) => {
  const wsDir = await createTempWorkspace()
  t.after(() => rm(wsDir, { recursive: true, force: true }))

  const res = await createDraftSpec(wsDir, {
    sourceMode: 'session',
    sourceNodeId: 'n-grill-session-1',
    title: '单会话立题直连规格',
    slug: 'direct-grill-spec',
    problemStatement: '通过单会话立题确认离线缓存策略。',
    sessionDecisions: [
      { id: 'round-1', title: '缓存淘汰算法', body: '采用确定性 LRU，容量上限 2 GB。' },
    ],
    prototypeExcerpts: [
      { title: '缓存淘汰原型结论', summary: '实测 2 GB 上限下命中率 94%。' },
    ],
    verificationSeam: '通过宿主真源读写测试验证缓存淘汰与持久化一致性。',
  })

  assert.equal(res.spec.state, 'draft')
  assert.equal(res.spec.sourceMode, 'session')
  assert.equal(res.spec.sourceNodeId, 'n-grill-session-1')
  assert.match(res.spec.body, /采用确定性 LRU，容量上限 2 GB/)
  assert.match(res.spec.body, /命中率 94%/)
})

test('/to-tickets refuses disk writes before Quiz confirmation, executes two-phase atomic write for wide-refactor expand->migrate->contract, forces state:open & claimed_by:null & zero triage labels, and exposes readiness', async (t) => {
  const wsDir = await createTempWorkspace()
  t.after(() => rm(wsDir, { recursive: true, force: true }))

  const draft = await createDraftSpec(wsDir, {
    sourceMode: 'session',
    title: '共享契约宽重构规格',
    slug: 'wide-contract-refactor',
    verificationSeam: '通过全量协议测试与宿主路由集成测试验证双读切换。',
  })
  const { spec } = await confirmSpecVerificationSeamAndLock(wsDir, draft.spec.id, {
    verificationSeam: '通过全量协议测试与宿主路由集成测试验证双读切换。',
  })

  const issuesDir = join(wsDir, '.phytory', 'work', 'specs', spec.slug, 'issues')

  const wideSlices = [
    {
      draftKey: 'contract',
      title: '收缩移除旧字段兼容层',
      delivery: '删除旧字段读取路径并验证全量测试通过',
      slicePattern: 'contract',
      blockedByDraftKeys: ['migrate-host', 'migrate-ui'],
    },
    {
      draftKey: 'migrate-host',
      title: '迁移宿主存储层至新字段',
      delivery: '宿主读写门面切换至新契约并过集成测试',
      slicePattern: 'migrate',
      blockedByDraftKeys: ['expand'],
    },
    {
      draftKey: 'migrate-ui',
      title: '迁移画布投影层至新字段',
      delivery: '前端投影与卡片切换至新契约并过单测',
      slicePattern: 'migrate',
      blockedByDraftKeys: ['expand'],
    },
    {
      draftKey: 'expand',
      title: '扩展双读双写共享契约',
      delivery: '协议包新增兼容字段且旧调用方零回归',
      slicePattern: 'expand',
      blockedByDraftKeys: [],
    },
  ]

  // 1. Preview Quiz MUST write zero files to disk
  const quiz = await previewTicketsDraftQuiz(wsDir, spec.id, {
    planMode: 'wide-refactor',
    slices: wideSlices,
  })
  assert.equal(quiz.orderedSlices.length, 4)
  assert.equal(quiz.orderedSlices[0].draftKey, 'expand')
  assert.equal(quiz.orderedSlices[0].number, 1)
  assert.equal(quiz.orderedSlices[3].draftKey, 'contract')
  assert.equal(existsSync(issuesDir), false, 'Preview quiz must NOT write issues/ directory to disk')

  // 2. Commit WITHOUT quizConfirmed: true MUST fail 409 and write zero files
  await assert.rejects(
    () => commitTicketsTwoPhase(wsDir, spec.id, {
      quizConfirmed: false,
      planMode: 'wide-refactor',
      slices: wideSlices,
    }),
    (err) => err.status === 409 && err.code === 'QUIZ_CONFIRMATION_REQUIRED',
  )
  assert.equal(existsSync(issuesDir), false, 'Unconfirmed commit must NOT write any slice files')

  // 3. Commit with cyclic dependency MUST reject BEFORE writing any files
  await assert.rejects(
    () => commitTicketsTwoPhase(wsDir, spec.id, {
      quizConfirmed: true,
      planMode: 'vertical',
      slices: [
        { draftKey: 'a', title: '切片 A', delivery: '交付 A', slicePattern: 'vertical', blockedByDraftKeys: ['b'] },
        { draftKey: 'b', title: '切片 B', delivery: '交付 B', slicePattern: 'vertical', blockedByDraftKeys: ['a'] },
      ],
    }),
    (err) => err.status === 400 && err.code === 'DEPENDENCY_CYCLE',
  )
  assert.equal(existsSync(issuesDir), false, 'Cyclic plan must reject before writing any slice files')

  // 4. Commit WITH quizConfirmed: true -> two-phase atomic disk write
  const committed = await commitTicketsTwoPhase(wsDir, spec.id, {
    quizConfirmed: true,
    planMode: 'wide-refactor',
    slices: wideSlices,
  })
  assert.equal(committed.slices.length, 4)
  const files = (await readdir(issuesDir)).sort()
  assert.equal(files.length, 4)
  assert.ok(files[0].startsWith('01-'))
  assert.ok(files[1].startsWith('02-'))
  assert.ok(files[2].startsWith('03-'))
  assert.ok(files[3].startsWith('04-'))

  // Verify execution domain invariants on real disk files
  const [expandSlice, migrateA, migrateB, contractSlice] = committed.slices
  for (const slc of committed.slices) {
    assert.equal(slc.kind, 'slice')
    assert.equal(slc.domain, 'execution')
    assert.equal(slc.state, 'open')
    assert.equal(slc.claimedBy, null)
    const raw = await readFile(join(wsDir, slc.relativePath), 'utf8')
    const parsed = parseMarkdownFrontmatter(raw)
    assert.equal(parsed.ok, true)
    assert.equal(parsed.frontmatter.state, 'open')
    assert.equal(parsed.frontmatter.claimed_by, null)
    assert.equal(parsed.frontmatter.triage_category, undefined)
    assert.equal(parsed.frontmatter.labels, undefined)
  }

  assert.equal(expandSlice.slicePattern, 'expand')
  assert.deepEqual(expandSlice.blockedBy, [])
  assert.equal(migrateA.slicePattern, 'migrate')
  assert.deepEqual(migrateA.blockedBy, [expandSlice.id])
  assert.equal(migrateB.slicePattern, 'migrate')
  assert.deepEqual(migrateB.blockedBy, [expandSlice.id])
  assert.equal(contractSlice.slicePattern, 'contract')
  assert.deepEqual([...contractSlice.blockedBy].sort(), [migrateA.id, migrateB.id].sort())

  // 5. Inspect execution readiness (downstream #41 seam)
  const readiness = await inspectSpecExecutionReadiness(wsDir, spec.id)
  assert.equal(readiness.readyForExecution, true)
  assert.deepEqual(readiness.frontierIds, [expandSlice.id])
  assert.deepEqual(readiness.blockedMap[migrateA.id], [expandSlice.id])
  assert.deepEqual(readiness.blockedMap[migrateB.id], [expandSlice.id])
  assert.deepEqual(readiness.blockedMap[contractSlice.id], [migrateA.id, migrateB.id].sort())
  assert.equal(readiness.layers.layerById[expandSlice.id], 0)
  assert.equal(readiness.layers.layerById[migrateA.id], 1)
  assert.equal(readiness.layers.layerById[migrateB.id], 1)
  assert.equal(readiness.layers.layerById[contractSlice.id], 2)

  // Marking expandSlice done immediately promotes BOTH migrate slices into the executable frontier
  await updateWorkItem(wsDir, expandSlice.id, { state: 'done' })
  const readinessAfterExpand = await inspectSpecExecutionReadiness(wsDir, spec.id)
  assert.deepEqual(readinessAfterExpand.frontierIds, [migrateA.id, migrateB.id].sort())
  assert.equal(readinessAfterExpand.blockedMap[migrateA.id], undefined)
  assert.deepEqual(readinessAfterExpand.blockedMap[contractSlice.id], [migrateA.id, migrateB.id].sort())
})

test('HTTP routes under /thoughtdag/api/phytory/spec-tickets/* serve full /to-spec and /to-tickets lifecycle', async (t) => {
  const wsDir = await createTempWorkspace()
  t.after(() => rm(wsDir, { recursive: true, force: true }))
  const { effort } = await seedEffortWithDecisions(wsDir)

  const ctx = {
    workspaceRegistry: {
      get: (id) => (id === 'ws-http' ? { id, path: wsDir } : null),
    },
  }
  const { handler } = createPhytorySpecTicketsHandler(ctx, {})
  const host = createInMemoryHost(handler, { prefix: SPEC_TICKETS_API_BASE })
  t.after(() => host.close())

  // 1. Inspect effort -> 409 OPEN_DECISIONS_REMAIN
  const inspectBlocked = await host.post('/inspect-effort', {
    workspaceId: 'ws-http',
    effortIdOrSlug: effort.slug,
  })
  assert.equal(inspectBlocked.status, 409)
  assert.equal(inspectBlocked.json.code, 'OPEN_DECISIONS_REMAIN')

  // 2. Create partial draft spec -> 201
  const draftRes = await host.post('/specs/draft', {
    workspaceId: 'ws-http',
    sourceMode: 'map',
    effortIdOrSlug: effort.slug,
    allowPartial: true,
    title: 'HTTP 批次校准规格',
    slug: 'http-batch-spec',
  })
  assert.equal(draftRes.status, 201)
  const draftJson = draftRes.json
  assert.equal(draftJson.spec.state, 'draft')
  assert.equal(draftJson.snapshot.initialized, true)

  // 3. Lock verification seam -> 200
  const lockRes = await host.post(`/specs/${encodeURIComponent(draftJson.spec.id)}/lock`, {
    workspaceId: 'ws-http',
    verificationSeam: '通过宿主 HTTP 路由端到端验证。',
  })
  assert.equal(lockRes.status, 200)
  assert.equal(lockRes.json.spec.state, 'locked')

  // 4. Preview quiz (0 disk files) -> 200
  const slices = [
    { draftKey: 's1', title: '垂直切片 1', delivery: '端到端交付 1', slicePattern: 'vertical', blockedByDraftKeys: [] },
    { draftKey: 's2', title: '垂直切片 2', delivery: '端到端交付 2', slicePattern: 'vertical', blockedByDraftKeys: ['s1'] },
  ]
  const previewRes = await host.post(`/specs/${encodeURIComponent(draftJson.spec.id)}/tickets/preview`, {
    workspaceId: 'ws-http',
    planMode: 'vertical',
    slices,
  })
  assert.equal(previewRes.status, 200)
  assert.equal(previewRes.json.quiz.orderedSlices.length, 2)

  // 5. Commit with quizConfirmed: true -> 201
  const commitRes = await host.post(`/specs/${encodeURIComponent(draftJson.spec.id)}/tickets/commit`, {
    workspaceId: 'ws-http',
    quizConfirmed: true,
    planMode: 'vertical',
    slices,
  })
  assert.equal(commitRes.status, 201)
  const commitJson = commitRes.json
  assert.equal(commitJson.slices.length, 2)
  assert.equal(commitJson.snapshot.frontierIds.includes(commitJson.slices[0].id), true)

  // 6. GET readiness -> 200
  const readyRes = await host.get(`/specs/${encodeURIComponent(draftJson.spec.id)}/readiness?workspaceId=ws-http`)
  assert.equal(readyRes.status, 200)
  assert.equal(readyRes.json.readyForExecution, true)
  assert.deepEqual(readyRes.json.frontierIds, [commitJson.slices[0].id])
})

test('Q14=A: spec lock and tickets commit enforce optional expectedEtag with 409 ETAG_CONFLICT and zero side-effect writes', async (t) => {
  const wsDir = await createTempWorkspace()
  t.after(() => rm(wsDir, { recursive: true, force: true }))
  const { effort } = await seedEffortWithDecisions(wsDir)
  const ctx = {
    workspaceRegistry: {
      get: (id) => (id === 'ws-etag' ? { id, path: wsDir } : null),
    },
  }
  const { handler } = createPhytorySpecTicketsHandler(ctx, {})
  const host = createInMemoryHost(handler, { prefix: SPEC_TICKETS_API_BASE })
  t.after(() => host.close())

  const draftRes = await host.post('/specs/draft', {
    workspaceId: 'ws-etag',
    sourceMode: 'map',
    effortIdOrSlug: effort.slug,
    allowPartial: true,
    title: 'ETag 规格测试',
    slug: 'etag-spec',
  })
  assert.equal(draftRes.status, 201)
  const spec = draftRes.json.spec

  // Mismatched expectedEtag on lock -> 409 ETAG_CONFLICT, spec remains draft
  const staleLock = await host.post(`/specs/${encodeURIComponent(spec.id)}/lock`, {
    workspaceId: 'ws-etag',
    verificationSeam: '测试接缝',
    expectedEtag: 'stale-spec-etag',
  })
  assert.equal(staleLock.status, 409)
  assert.equal(staleLock.json.code, 'ETAG_CONFLICT')
  assert.equal(staleLock.json.diskEtag, spec.etag)

  // Matching expectedEtag locks spec cleanly
  const okLock = await host.post(`/specs/${encodeURIComponent(spec.id)}/lock`, {
    workspaceId: 'ws-etag',
    verificationSeam: '测试接缝',
    expectedEtag: spec.etag,
  })
  assert.equal(okLock.status, 200)
  const lockedSpec = okLock.json.spec
  assert.equal(lockedSpec.state, 'locked')

  // Mismatched expectedEtag on tickets commit -> 409 ETAG_CONFLICT with zero slices written
  const staleCommit = await host.post(`/specs/${encodeURIComponent(lockedSpec.id)}/tickets/commit`, {
    workspaceId: 'ws-etag',
    quizConfirmed: true,
    planMode: 'vertical',
    expectedEtag: spec.etag, // old draft etag!
    slices: [
      { draftKey: 's1', title: '切片 1', delivery: '交付 1', slicePattern: 'vertical', blockedByDraftKeys: [] },
    ],
  })
  assert.equal(staleCommit.status, 409)
  assert.equal(staleCommit.json.code, 'ETAG_CONFLICT')
  assert.equal(staleCommit.json.diskEtag, lockedSpec.etag)

  const okCommit = await host.post(`/specs/${encodeURIComponent(lockedSpec.id)}/tickets/commit`, {
    workspaceId: 'ws-etag',
    quizConfirmed: true,
    planMode: 'vertical',
    expectedEtag: lockedSpec.etag,
    slices: [
      { draftKey: 's1', title: '切片 1', delivery: '交付 1', slicePattern: 'vertical', blockedByDraftKeys: [] },
    ],
  })
  assert.equal(okCommit.status, 201)
  assert.equal(okCommit.json.slices.length, 1)
})

test('createDraftSpec allocates distinct non-spec slugs for distinct and duplicate pure-Chinese titles across session & map modes while keeping explicit slug collision 409', async (t) => {
  const wsDir = await createTempWorkspace()
  t.after(() => rm(wsDir, { recursive: true, force: true }))

  // 1) Session mode: two distinct pure-Chinese titles + one duplicate identical title -> 3 distinct directories & work-frame IDs
  const draftA = await createDraftSpec(wsDir, {
    sourceMode: 'session',
    title: '介绍一下这个数据 — 规格',
  })
  const draftB = await createDraftSpec(wsDir, {
    sourceMode: 'session',
    title: '模型对比实验 — 规格',
  })
  const draftADup = await createDraftSpec(wsDir, {
    sourceMode: 'session',
    title: '介绍一下这个数据 — 规格',
  })

  assert.match(draftA.spec.slug, /^spec-[0-9a-f]{8}$/)
  assert.match(draftB.spec.slug, /^spec-[0-9a-f]{8}$/)
  assert.equal(draftADup.spec.slug, `${draftA.spec.slug}-2`)
  assert.notEqual(draftA.spec.slug, 'spec')
  assert.notEqual(draftB.spec.slug, 'spec')
  assert.notEqual(draftA.spec.slug, draftB.spec.slug)

  const sessionSlugs = [draftA.spec.slug, draftB.spec.slug, draftADup.spec.slug]
  assert.equal(new Set(sessionSlugs).size, 3)
  assert.equal(new Set(sessionSlugs.map((slug) => `work-frame:spec:${slug}`)).size, 3)
  for (const draft of [draftA, draftB, draftADup]) {
    assert.equal(existsSync(join(wsDir, draft.spec.relativePath)), true)
  }

  // 2) Map mode: pure-Chinese Wayfinder effort + two auto-derived specs from same effort -> non-colliding slugs
  const { effort } = await createWayfinderEffort(wsDir, {
    title: '多组学数据探索',
    destination: '产出多组学质量控制规格',
  })
  assert.match(effort.slug, /^effort-[0-9a-f]{8}$/)
  const mapDraft1 = await createDraftSpec(wsDir, {
    sourceMode: 'map',
    effortIdOrSlug: effort.id,
    allowPartial: true,
  })
  const mapDraft2 = await createDraftSpec(wsDir, {
    sourceMode: 'map',
    effortIdOrSlug: effort.id,
    allowPartial: true,
  })
  assert.equal(mapDraft1.spec.slug, `${effort.slug}-spec`)
  assert.equal(mapDraft2.spec.slug, `${effort.slug}-spec-2`)

  // 3) Explicit caller-pinned colliding slug MUST still reject with 409
  await createDraftSpec(wsDir, {
    sourceMode: 'session',
    title: '手动固定标识规格一',
    slug: 'manual-pinned-spec',
  })
  await assert.rejects(
    () => createDraftSpec(wsDir, {
      sourceMode: 'session',
      title: '手动固定标识规格二',
      slug: 'manual-pinned-spec',
    }),
    (err) => err.status === 409,
  )
})
