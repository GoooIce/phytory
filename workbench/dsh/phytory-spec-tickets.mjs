/**
 * Host `/to-spec` & `/to-tickets` orchestration and HTTP routes (Spec #33, Ticket #40;
 * exposes `inspectSpecExecutionReadiness` for downstream Ticket #41 `/implement` & `/implement-spec`).
 *
 * Mounts `/thoughtdag/api/phytory/spec-tickets/*`:
 *   - POST /thoughtdag/api/phytory/spec-tickets/inspect-effort
 *   - POST /thoughtdag/api/phytory/spec-tickets/specs/draft
 *   - POST /thoughtdag/api/phytory/spec-tickets/specs/:id/lock
 *   - POST /thoughtdag/api/phytory/spec-tickets/specs/:id/tickets/preview
 *   - POST /thoughtdag/api/phytory/spec-tickets/specs/:id/tickets/commit
 *   - GET  /thoughtdag/api/phytory/spec-tickets/specs/:id/readiness
 *
 * Strictly isolated from the append-only human & hypothesis ledgers (ADR-0002).
 */
import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { basename, extname, join, relative, sep } from 'node:path'
import { parseMarkdownFrontmatter } from '../../packages/workbench-protocols/src/frontmatter.mjs'
import {
  SPEC_TICKETS_API_BASE,
  buildSliceMarkdownBody,
  buildSpecMarkdownBody,
  computeSliceTopologicalLayers,
  evaluateWayfinderSpecGate,
  normalizeHandedOffSpecs,
  updateSpecVerificationSeamSection,
  validateSliceDraftPlan,
} from '../../packages/workbench-protocols/src/phytory-spec-tickets-contract.mjs'
import {
  computeBlockedMap,
  computeFrontierIds,
  deriveDependencyEdges,
  detectDependencyCycle,
  slugifyWorkItemTitle,
} from '../../packages/workbench-protocols/src/phytory-work-contract.mjs'
import {
  HostRouteError,
  failHostRoute as fail,
  fence,
  safeService,
  sendJson as send,
  trustedHostSet,
} from './host-utils.mjs'
import { rebuildPhytoryIndex } from './phytory-index.mjs'
import {
  assertSafeWorkspacePath,
  createWorkItem,
  deleteWorkItemFile,
  initPhytoryWorkspace,
  isPhytoryInitialized,
  resolveSafeWorkspaceFile,
  scanPhytoryTruth,
  updateWorkItem,
  withSerialLock,
} from './phytory-store.mjs'
import { inspectEffortReadiness } from './phytory-wayfinder.mjs'

const MAX_JSON_BODY = 1024 * 1024

function toPosix(relPath) {
  return relPath.split(sep).join('/')
}

function findSpec(truth, specIdOrSlug) {
  return truth.workItems.find(
    (item) => item.kind === 'spec' && (item.id === specIdOrSlug || item.slug === specIdOrSlug),
  ) ?? null
}

async function readResearchFilesLosslessly(workspaceReal, effortSlug, explicitPaths = []) {
  const pathSet = new Set(
    (Array.isArray(explicitPaths) ? explicitPaths : [])
      .filter((p) => typeof p === 'string' && p.trim())
      .map((p) => p.trim().replaceAll('\\', '/')),
  )

  const researchDirRel = `.phytory/work/efforts/${effortSlug}/research`
  const researchDirFull = join(workspaceReal, '.phytory', 'work', 'efforts', effortSlug, 'research')
  if (existsSync(researchDirFull)) {
    const entries = await readdir(researchDirFull, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (entry.isFile() && !entry.isSymbolicLink() && extname(entry.name).toLowerCase() === '.md') {
        pathSet.add(toPosix(relative(workspaceReal, join(researchDirFull, entry.name))))
      }
    }
  }

  const reports = []
  for (const relPath of [...pathSet].sort()) {
    try {
      const resolved = await resolveSafeWorkspaceFile(workspaceReal, relPath)
      const raw = await readFile(resolved.targetPath, 'utf8')
      const parsed = parseMarkdownFrontmatter(raw)
      const title = parsed.ok && typeof parsed.frontmatter.title === 'string' && parsed.frontmatter.title.trim()
        ? parsed.frontmatter.title.trim()
        : basename(relPath, '.md')
      const content = parsed.ok ? parsed.body.trim() : raw.trim()
      reports.push({
        relativePath: resolved.relativePath,
        title,
        content,
      })
    } catch {
      // Skip missing or out-of-workspace pointers cleanly without fabricating content
    }
  }
  return reports
}

async function collectPrototypeExcerpts(workspaceReal, resolvedTickets, extraExcerpts = []) {
  const excerpts = []
  for (const ticket of resolvedTickets) {
    if (ticket.decisionType === 'prototype') {
      excerpts.push({
        title: `原型决策票 [${ticket.id}] ${ticket.title}`,
        summary: ticket.body?.trim() || '已完成原型验证。',
        relativePath: ticket.relativePath,
      })
    }
  }

  for (const entry of Array.isArray(extraExcerpts) ? extraExcerpts : []) {
    if (typeof entry === 'string' && entry.trim()) {
      excerpts.push({ title: '原型决策片段', summary: entry.trim() })
    } else if (entry && typeof entry === 'object') {
      let content = typeof entry.summary === 'string' ? entry.summary.trim() : (typeof entry.content === 'string' ? entry.content.trim() : '')
      const relPath = typeof entry.relativePath === 'string' && entry.relativePath.trim()
        ? entry.relativePath.trim()
        : undefined
      if (!content && relPath) {
        try {
          const resolved = await resolveSafeWorkspaceFile(workspaceReal, relPath)
          const raw = await readFile(resolved.targetPath, 'utf8')
          const parsed = parseMarkdownFrontmatter(raw)
          content = (parsed.ok ? parsed.body : raw).trim().slice(0, 1200)
        } catch {
          // Ignore unreadable optional path
        }
      }
      if (content || relPath) {
        excerpts.push({
          title: typeof entry.title === 'string' && entry.title.trim() ? entry.title.trim() : '原型决策片段',
          summary: content || '已关联原型交接包。',
          ...(relPath ? { relativePath: relPath } : {}),
        })
      }
    }
  }
  return excerpts
}

/**
 * Inspect and losslessly gather ALL resolved decision ticket full bodies,
 * research reports, and prototype excerpts from a Wayfinder Exploration Map.
 * Default hard-blocks with `409 OPEN_DECISIONS_REMAIN` when open decision tickets exist.
 */
export async function prepareSpecFromEffort(
  workspaceRoot,
  { effortIdOrSlug, allowPartial = false, prototypeExcerpts = [] } = {},
) {
  if (typeof effortIdOrSlug !== 'string' || !effortIdOrSlug.trim()) {
    throw new HostRouteError(400, '需要提供探索地图 ID 或目录标识（effortIdOrSlug）')
  }
  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot)
  const readiness = await inspectEffortReadiness(workspaceReal, effortIdOrSlug.trim())
  const gate = evaluateWayfinderSpecGate(readiness, { allowPartial: Boolean(allowPartial) })

  if (gate.blocked) {
    const err = new HostRouteError(409, gate.message)
    err.code = gate.code
    err.details = {
      code: gate.code,
      effortId: readiness.effort.id,
      effortSlug: readiness.effort.slug,
      effortTitle: readiness.effort.title,
      openTickets: gate.openTickets,
      fogItems: gate.fogItems,
      resolvedCount: readiness.resolvedTickets.length,
    }
    throw err
  }

  // Gather ALL resolved decision tickets' full bodies — never rely solely on map single-line summaries
  const resolvedById = new Map(readiness.resolvedTickets.map((t) => [t.id, t]))
  const resolvedDecisions = []
  for (const ticket of readiness.resolvedTickets) {
    resolvedDecisions.push({
      id: ticket.id,
      title: ticket.title,
      decisionType: ticket.decisionType ?? 'grilling',
      relativePath: ticket.relativePath,
      body: ticket.body,
      researchPath: ticket.researchPath ?? null,
    })
  }
  // Also preserve any `Decisions so far` pointer whose ticket was already archived/external
  for (const pointer of readiness.decisionsSoFar ?? []) {
    if (!resolvedById.has(pointer.workItemId)) {
      resolvedDecisions.push({
        id: pointer.workItemId,
        title: pointer.title,
        decisionType: pointer.decisionType ?? 'grilling',
        body: pointer.summary || '（已在探索地图记录结论）',
        researchPath: pointer.researchPath ?? null,
      })
    }
  }

  const explicitResearchPaths = [
    ...(readiness.researchPaths ?? []),
    ...(readiness.decisionsSoFar ?? []).map((d) => d.researchPath).filter(Boolean),
  ]
  const researchReports = await readResearchFilesLosslessly(workspaceReal, readiness.effort.slug, explicitResearchPaths)
  const protoList = await collectPrototypeExcerpts(workspaceReal, readiness.resolvedTickets, prototypeExcerpts)

  const suggestedTitle = `${readiness.effort.title} — 规格`
  const suggestedSlug = slugifyWorkItemTitle(`${readiness.effort.slug}-spec`, 'spec')
  const suggestedVerificationSeam = readiness.effort.destination
    ? `围绕「${readiness.effort.destination}」在最高层公开接口（宿主真源路由与 1440×900 浏览器画布）端到端验收外部行为。`
    : '围绕最高层公开接口与真实工作区端到端验收外部可观测行为。'

  return {
    effort: readiness.effort,
    isPartialSpec: gate.isPartialSpec,
    openTickets: gate.openTickets,
    fogItems: gate.fogItems,
    outOfScopeItems: readiness.outOfScopeItems ?? [],
    deferredOutOfScope: gate.deferredOutOfScope,
    resolvedDecisions,
    researchReports,
    prototypeExcerpts: protoList,
    suggestedTitle,
    suggestedSlug,
    suggestedVerificationSeam,
  }
}

async function upsertEffortHandedOffSpecPointer(workspaceReal, effortIdOrSlug, specRecord) {
  const truth = await scanPhytoryTruth(workspaceReal)
  const effort = truth.workItems.find(
    (item) => item.kind === 'effort' && (item.id === effortIdOrSlug || item.slug === effortIdOrSlug),
  )
  if (!effort) return null

  const nextPointers = normalizeHandedOffSpecs([
    ...(effort.handedOffSpecs ?? []),
    {
      specId: specRecord.id,
      specSlug: specRecord.slug,
      title: specRecord.title,
      relativePath: specRecord.relativePath,
      state: specRecord.state,
      handedOffAt: new Date().toISOString(),
    },
  ])

  // Source exploration map MUST remain open; only update its `handed_off_specs` pointer chip!
  return updateWorkItem(workspaceReal, effort.id, {
    handedOffSpecs: nextPointers,
  })
}

/**
 * Create a `draft` Spec (`.phytory/work/specs/<feature-slug>/spec.md`) from either:
 *   - `sourceMode: 'map'` (Wayfinder Exploration Map Fresh handoff with lossless ingestion & open-ticket gate)
 *   - `sourceMode: 'session'` (single-session `/grill-with-docs` continuous handoff + optional prototype excerpts)
 */
export async function createDraftSpec(workspaceRoot, input = {}) {
  if (!isPhytoryInitialized(workspaceRoot)) {
    await initPhytoryWorkspace(workspaceRoot)
  }
  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot)
  const sourceMode = input.sourceMode === 'session' ? 'session' : 'map'

  if (sourceMode === 'map') {
    const effortRef = typeof input.effortIdOrSlug === 'string' && input.effortIdOrSlug.trim()
      ? input.effortIdOrSlug.trim()
      : (typeof input.effortId === 'string' && input.effortId.trim() ? input.effortId.trim() : input.effortSlug)

    const prepared = await prepareSpecFromEffort(workspaceReal, {
      effortIdOrSlug: effortRef,
      allowPartial: Boolean(input.allowPartial),
      prototypeExcerpts: input.prototypeExcerpts,
    })

    const title = typeof input.title === 'string' && input.title.trim()
      ? input.title.trim()
      : prepared.suggestedTitle
    const slug = typeof input.slug === 'string' && input.slug.trim()
      ? slugifyWorkItemTitle(input.slug.trim(), prepared.suggestedSlug)
      : prepared.suggestedSlug
    const verificationSeam = typeof input.verificationSeam === 'string' && input.verificationSeam.trim()
      ? input.verificationSeam.trim()
      : prepared.suggestedVerificationSeam
    const problemStatement = typeof input.problemStatement === 'string' && input.problemStatement.trim()
      ? input.problemStatement.trim()
      : (prepared.effort.destination || `折叠探索地图「${prepared.effort.title}」的已定决策。`)

    const body = buildSpecMarkdownBody({
      title,
      sourceMode: 'map',
      sourceSummary: `探索地图 [${prepared.effort.id}] ${prepared.effort.title}（${prepared.effort.relativePath}）`,
      problemStatement,
      resolvedDecisions: prepared.resolvedDecisions,
      researchExcerpts: prepared.researchReports,
      prototypeExcerpts: prepared.prototypeExcerpts,
      outOfScopeItems: prepared.outOfScopeItems,
      deferredOutOfScope: prepared.deferredOutOfScope,
      verificationSeam,
      isPartialSpec: prepared.isPartialSpec,
    })

    const spec = await createWorkItem(workspaceReal, {
      kind: 'spec',
      state: 'draft',
      title,
      slug,
      verificationSeam,
      sourceMode: 'map',
      sourceEffortId: prepared.effort.id,
      sourceEffortSlug: prepared.effort.slug,
      ...(typeof input.sourceNodeId === 'string' && input.sourceNodeId.trim()
        ? { sourceNodeId: input.sourceNodeId.trim() }
        : {}),
      partialSpec: prepared.isPartialSpec,
      verificationSeamConfirmed: false,
      verificationSeamRounds: 0,
      sourceDecisionIds: prepared.resolvedDecisions.map((d) => d.id).filter(Boolean),
      sourceResearchPaths: prepared.researchReports.map((r) => r.relativePath).filter(Boolean),
      sourcePrototypeRefs: prepared.prototypeExcerpts.map((p) => p.relativePath || p.title).filter(Boolean),
      body,
    })

    const sourceEffort = await upsertEffortHandedOffSpecPointer(workspaceReal, prepared.effort.id, spec)

    return {
      spec,
      sourceEffort,
      isPartialSpec: prepared.isPartialSpec,
      deferredOutOfScope: prepared.deferredOutOfScope,
      ingestedDecisionCount: prepared.resolvedDecisions.length,
      ingestedResearchPaths: prepared.researchReports.map((r) => r.relativePath),
      prototypeExcerptCount: prepared.prototypeExcerpts.length,
    }
  }

  // Direct single-session `/grill-with-docs` entry
  const title = typeof input.title === 'string' && input.title.trim() ? input.title.trim() : ''
  if (!title) {
    throw new HostRouteError(400, '单会话立题生成规格需要提供规格标题')
  }
  const slug = typeof input.slug === 'string' && input.slug.trim()
    ? slugifyWorkItemTitle(input.slug.trim(), 'spec')
    : slugifyWorkItemTitle(title, 'spec')
  const verificationSeam = typeof input.verificationSeam === 'string' && input.verificationSeam.trim()
    ? input.verificationSeam.trim()
    : '围绕最高层公开接口与真实工作区端到端验证外部可观测行为。'

  const sessionDecisions = Array.isArray(input.sessionDecisions) ? input.sessionDecisions : []
  const protoList = await collectPrototypeExcerpts(workspaceReal, [], input.prototypeExcerpts)
  const outOfScopeItems = Array.isArray(input.outOfScopeItems) ? input.outOfScopeItems : []

  const body = buildSpecMarkdownBody({
    title,
    sourceMode: 'session',
    sourceSummary: input.sourceNodeId
      ? `单会话立题节点 ${input.sourceNodeId}`
      : '单会话 /grill-with-docs 连续立题',
    problemStatement: typeof input.problemStatement === 'string' ? input.problemStatement : '',
    resolvedDecisions: sessionDecisions,
    prototypeExcerpts: protoList,
    outOfScopeItems,
    verificationSeam,
    isPartialSpec: false,
  })

  const spec = await createWorkItem(workspaceReal, {
    kind: 'spec',
    state: 'draft',
    title,
    slug,
    verificationSeam,
    sourceMode: 'session',
    ...(typeof input.sourceNodeId === 'string' && input.sourceNodeId.trim()
      ? { sourceNodeId: input.sourceNodeId.trim() }
      : {}),
    partialSpec: false,
    verificationSeamConfirmed: false,
    verificationSeamRounds: 0,
    sourceDecisionIds: sessionDecisions.map((d) => d?.id).filter((v) => typeof v === 'string' && v.trim()),
    sourceResearchPaths: [],
    sourcePrototypeRefs: protoList.map((p) => p.relativePath || p.title).filter(Boolean),
    body,
  })

  return {
    spec,
    sourceEffort: null,
    isPartialSpec: false,
    deferredOutOfScope: [],
    ingestedDecisionCount: sessionDecisions.length,
    ingestedResearchPaths: [],
    prototypeExcerptCount: protoList.length,
  }
}

/**
 * Single-round Verification Seam confirmation that atomically locks `spec.md` (`draft -> locked`).
 * Rejects additional lock rounds once locked (`409 SPEC_ALREADY_LOCKED`).
 * Updates source Exploration Map's `handed_off_specs` chip while keeping the map open.
 */
export async function confirmSpecVerificationSeamAndLock(
  workspaceRoot,
  specIdOrSlug,
  { verificationSeam, verificationNotes = '', expectedEtag } = {},
) {
  const cleanSeam = typeof verificationSeam === 'string' ? verificationSeam.trim() : ''
  if (!cleanSeam) {
    throw new HostRouteError(400, '锁稿前必须填写并确认最高层验证接缝（Verification Seam）')
  }
  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot)

  return withSerialLock(`spec-lock:${workspaceReal}:${specIdOrSlug}`, async () => {
    const truth = await scanPhytoryTruth(workspaceReal)
    const spec = findSpec(truth, specIdOrSlug)
    if (!spec) {
      throw new HostRouteError(404, `未找到对应的规格：${specIdOrSlug}`)
    }
    if (spec.state === 'locked') {
      const err = new HostRouteError(409, `规格 ${spec.id} 已完成验证接缝确认并锁稿，无需重复确认。`)
      err.code = 'SPEC_ALREADY_LOCKED'
      throw err
    }
    if (spec.state !== 'draft') {
      throw new HostRouteError(409, `规格 ${spec.id} 当前状态为 ${spec.state}，仅 draft 状态允许锁稿。`)
    }

    const nextBody = updateSpecVerificationSeamSection(spec.body, cleanSeam, verificationNotes)
    const lockedSpec = await updateWorkItem(workspaceReal, spec.id, {
      ...(expectedEtag ? { expectedEtag } : {}),
      state: 'locked',
      verificationSeam: cleanSeam,
      verificationSeamConfirmed: true,
      verificationSeamConfirmedAt: new Date().toISOString(),
      verificationSeamRounds: 1,
      body: nextBody,
    })

    let sourceEffort = null
    if (lockedSpec.sourceEffortId || lockedSpec.sourceEffortSlug) {
      sourceEffort = await upsertEffortHandedOffSpecPointer(
        workspaceReal,
        lockedSpec.sourceEffortId || lockedSpec.sourceEffortSlug,
        lockedSpec,
      )
    }

    return {
      spec: lockedSpec,
      sourceEffort,
    }
  })
}

/**
 * Pure Quiz draft preview for `/to-tickets` — validates plan, cycle freedom,
 * `slice_pattern`, and wide-refactor order with ZERO disk writes.
 */
export async function previewTicketsDraftQuiz(
  workspaceRoot,
  specIdOrSlug,
  { planMode = 'vertical', slices = [] } = {},
) {
  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot)
  const truth = await scanPhytoryTruth(workspaceReal)
  const spec = findSpec(truth, specIdOrSlug)
  if (!spec) {
    throw new HostRouteError(404, `未找到对应的规格：${specIdOrSlug}`)
  }
  if (spec.state !== 'locked') {
    const err = new HostRouteError(409, `规格 ${spec.id} 当前为 ${spec.state}，必须先完成验证接缝锁稿（locked）才能切分切片。`)
    err.code = 'SPEC_NOT_LOCKED'
    throw err
  }

  const validation = validateSliceDraftPlan(slices, { planMode })
  if (!validation.ok) {
    const err = new HostRouteError(400, validation.error)
    err.code = validation.code
    if (validation.cycleKeys) err.details = { code: validation.code, cycleKeys: validation.cycleKeys }
    throw err
  }

  return {
    quizId: `quiz-${spec.id}-${Date.now().toString(36)}`,
    specId: spec.id,
    specSlug: spec.slug,
    specTitle: spec.title,
    verificationSeam: spec.verificationSeam ?? '',
    planMode: validation.planMode,
    maxLayer: validation.maxLayer,
    orderedSlices: validation.orderedSlices,
    diskWritesPerformed: 0,
  }
}

/**
 * Quiz-gated two-phase atomic disk write for `/to-tickets`:
 *   - Hard-blocks if `quizConfirmed !== true` (`409 QUIZ_CONFIRMATION_REQUIRED`)
 *   - Hard-blocks on any cycle, triage label leak, or invalid wide-refactor ordering BEFORE writing
 *   - Phase 1: creates numbered `.phytory/work/specs/<slug>/issues/01-<slug>.md` in topological order
 *     with forced execution-domain `state: open`, `claimed_by: null`, `slice_pattern`, zero triage labels
 *   - Phase 2: resolves immutable short IDs, re-verifies cycle freedom across the workspace graph,
 *     and atomically writes `blocked_by` edges (rolling back Phase 1 files on any failure)
 */
export async function commitTicketsTwoPhase(
  workspaceRoot,
  specIdOrSlug,
  { quizConfirmed = false, planMode = 'vertical', slices = [] } = {},
) {
  if (quizConfirmed !== true) {
    const err = new HostRouteError(409, '请先在内联切片草案 Quiz 中完成拍板确认，拍板前不会写入任何切片文件。')
    err.code = 'QUIZ_CONFIRMATION_REQUIRED'
    throw err
  }

  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot)
  return withSerialLock(`spec-tickets:${workspaceReal}:${specIdOrSlug}`, async () => {
    const truth = await scanPhytoryTruth(workspaceReal)
    const spec = findSpec(truth, specIdOrSlug)
    if (!spec) {
      throw new HostRouteError(404, `未找到对应的规格：${specIdOrSlug}`)
    }
    if (spec.state !== 'locked') {
      const err = new HostRouteError(409, `规格 ${spec.id} 当前为 ${spec.state}，必须先锁稿（locked）才能落盘执行切片。`)
      err.code = 'SPEC_NOT_LOCKED'
      throw err
    }

    const validation = validateSliceDraftPlan(slices, { planMode })
    if (!validation.ok) {
      const err = new HostRouteError(400, validation.error)
      err.code = validation.code
      if (validation.cycleKeys) err.details = { code: validation.code, cycleKeys: validation.cycleKeys }
      throw err
    }

    const createdPhase1 = []
    const idByDraftKey = new Map()
    const phase1FilePaths = []
    const phase2Edges = []

    try {
      // Phase 1: create numbered execution-domain slice files in topological order with empty `blocked_by`
      for (const draft of validation.orderedSlices) {
        const body = buildSliceMarkdownBody(draft, {
          specId: spec.id,
          specSlug: spec.slug,
          specTitle: spec.title,
          verificationSeam: spec.verificationSeam ?? '',
        })
        const created = await createWorkItem(workspaceReal, {
          kind: 'slice',
          title: draft.title,
          state: 'open',
          claimedBy: null,
          parentId: spec.id,
          parentSlug: spec.slug,
          blockedBy: [],
          slicePattern: draft.slicePattern,
          requireHumanGate: Boolean(draft.requireHumanGate),
          body,
        })
        createdPhase1.push({ draft, record: created })
        idByDraftKey.set(draft.draftKey, created.id)
        phase1FilePaths.push(created.relativePath)
      }

      // Phase 2: map draft blockers -> immutable short IDs, verify cycle freedom, and write `blocked_by`
      const postPhase1Truth = await scanPhytoryTruth(workspaceReal)
      const graphSnapshot = postPhase1Truth.workItems.map((item) => ({
        id: item.id,
        blockedBy: [...item.blockedBy],
      }))

      const plannedUpdates = []
      for (const { draft, record } of createdPhase1) {
        const resolvedBlockerIds = draft.blockedByDraftKeys
          .map((key) => idByDraftKey.get(key))
          .filter(Boolean)
        for (const blockerId of resolvedBlockerIds) {
          if (detectDependencyCycle(graphSnapshot, blockerId, record.id)) {
            const err = new HostRouteError(400, `写入依赖边 ${blockerId} → ${record.id} 会形成循环依赖，已中止并回滚。`)
            err.code = 'DEPENDENCY_CYCLE'
            throw err
          }
          const selfNode = graphSnapshot.find((n) => n.id === record.id)
          if (selfNode && !selfNode.blockedBy.includes(blockerId)) {
            selfNode.blockedBy.push(blockerId)
          }
          phase2Edges.push({ from: blockerId, to: record.id })
        }
        if (resolvedBlockerIds.length > 0) {
          plannedUpdates.push({ id: record.id, blockedBy: resolvedBlockerIds })
        }
      }

      const finalById = new Map(createdPhase1.map(({ record }) => [record.id, record]))
      for (const upd of plannedUpdates) {
        const updated = await updateWorkItem(workspaceReal, upd.id, {
          blockedBy: upd.blockedBy,
        })
        finalById.set(updated.id, updated)
      }

      const finalSlices = createdPhase1.map(({ record }) => finalById.get(record.id))
      const layers = computeSliceTopologicalLayers(finalSlices)

      return {
        spec,
        planMode: validation.planMode,
        slices: finalSlices,
        phase1FilePaths,
        phase2Edges,
        layers,
      }
    } catch (error) {
      // Atomic rollback of Phase 1 files if anything fails in Phase 1 or Phase 2
      for (const { record } of [...createdPhase1].reverse()) {
        await deleteWorkItemFile(workspaceReal, record.id).catch(() => {})
      }
      throw error
    }
  })
}

/**
 * Inspect a Spec's execution readiness, live derived blockedMap, executable frontier,
 * and topological layers (shared public seam for downstream Ticket #41 `/implement` & `/implement-spec`).
 */
export async function inspectSpecExecutionReadiness(workspaceRoot, specIdOrSlug) {
  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot)
  const truth = await scanPhytoryTruth(workspaceReal)
  const spec = findSpec(truth, specIdOrSlug)
  if (!spec) {
    throw new HostRouteError(404, `未找到对应的规格：${specIdOrSlug}`)
  }
  const slices = truth.workItems.filter(
    (item) => item.kind === 'slice' && (item.parentId === spec.id || item.parentSlug === spec.slug),
  )
  const edges = deriveDependencyEdges(slices)
  const blockedMap = computeBlockedMap(slices, edges)
  const frontierIds = computeFrontierIds(slices, blockedMap)
  const layers = computeSliceTopologicalLayers(slices)

  return {
    spec,
    slices,
    dependencyEdges: edges,
    blockedMap,
    frontierIds,
    layers,
    doneCount: slices.filter((s) => s.state === 'done').length,
    totalCount: slices.length,
    readyForExecution: spec.state === 'locked' && slices.length > 0 && !layers.hasCycle,
  }
}

async function readJsonBody(req) {
  let size = 0
  const chunks = []
  for await (const chunk of req) {
    const buf = Buffer.from(chunk)
    size += buf.length
    if (size > MAX_JSON_BODY) fail(413, '请求体过大')
    chunks.push(buf)
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim()
  if (!raw) return {}
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    fail(400, '请求体不是合法的 JSON')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    fail(400, '请求体必须是 JSON 对象')
  }
  return parsed
}

function validateWorkspaceId(raw) {
  if (typeof raw !== 'string' || !raw.trim() || /[\0/\\]/.test(raw)) {
    fail(400, '无效的 workspaceId')
  }
  return raw.trim()
}

function resolveWorkspace(ctx, workspaceId) {
  const registry = safeService(ctx, 'workspaceRegistry')
  if (!registry || typeof registry.get !== 'function') {
    fail(503, '工作区注册表不可用')
  }
  const workspace = registry.get(workspaceId)
  if (!workspace || typeof workspace.path !== 'string' || !workspace.path.trim()) {
    fail(404, `未找到本地工作区：${workspaceId}`)
  }
  return workspace
}

export function createPhytorySpecTicketsHandler(ctx, config = {}) {
  const mountPrefix = typeof config.mountPrefix === 'string' && config.mountPrefix.startsWith('/')
    ? config.mountPrefix.replace(/\/+$/, '')
    : '/thoughtdag'
  const prefix = `${mountPrefix}/api/phytory/spec-tickets`
  const trusted = trustedHostSet(config.trustedHosts)

  const handler = async function handlePhytorySpecTickets(req, res) {
    try {
      const url = new URL(req.url ?? '', 'http://localhost')
      const subpath = url.pathname.startsWith(prefix) ? (url.pathname.slice(prefix.length) || '/') : url.pathname
      fence(req, trusted, { requireOriginForNonGet: true })

      // POST /inspect-effort
      if (req.method === 'POST' && subpath === '/inspect-effort') {
        const body = await readJsonBody(req)
        const workspaceId = validateWorkspaceId(body.workspaceId)
        const workspace = resolveWorkspace(ctx, workspaceId)
        const prepared = await prepareSpecFromEffort(workspace.path, {
          effortIdOrSlug: body.effortIdOrSlug ?? body.effortId ?? body.effortSlug,
          allowPartial: Boolean(body.allowPartial),
          prototypeExcerpts: body.prototypeExcerpts,
        })
        return send(res, 200, prepared)
      }

      // POST /specs/draft
      if (req.method === 'POST' && subpath === '/specs/draft') {
        const body = await readJsonBody(req)
        const workspaceId = validateWorkspaceId(body.workspaceId)
        const workspace = resolveWorkspace(ctx, workspaceId)
        const result = await createDraftSpec(workspace.path, body)
        const snapshot = await rebuildPhytoryIndex(workspace.path, workspaceId)
        return send(res, 201, { ...result, snapshot })
      }

      // POST /specs/:id/lock
      const lockMatch = /^\/specs\/([^/]+)\/lock$/.exec(subpath)
      if (req.method === 'POST' && lockMatch) {
        const specId = decodeURIComponent(lockMatch[1])
        const body = await readJsonBody(req)
        const workspaceId = validateWorkspaceId(body.workspaceId)
        const workspace = resolveWorkspace(ctx, workspaceId)
        const result = await confirmSpecVerificationSeamAndLock(workspace.path, specId, {
          verificationSeam: body.verificationSeam,
          verificationNotes: body.verificationNotes,
          expectedEtag: body.expectedEtag,
        })
        const snapshot = await rebuildPhytoryIndex(workspace.path, workspaceId)
        return send(res, 200, { ...result, snapshot })
      }

      // POST /specs/:id/tickets/preview
      const previewMatch = /^\/specs\/([^/]+)\/tickets\/preview$/.exec(subpath)
      if (req.method === 'POST' && previewMatch) {
        const specId = decodeURIComponent(previewMatch[1])
        const body = await readJsonBody(req)
        const workspaceId = validateWorkspaceId(body.workspaceId)
        const workspace = resolveWorkspace(ctx, workspaceId)
        const quiz = await previewTicketsDraftQuiz(workspace.path, specId, {
          planMode: body.planMode ?? 'vertical',
          slices: body.slices,
        })
        return send(res, 200, { quiz })
      }

      // POST /specs/:id/tickets/commit
      const commitMatch = /^\/specs\/([^/]+)\/tickets\/commit$/.exec(subpath)
      if (req.method === 'POST' && commitMatch) {
        const specId = decodeURIComponent(commitMatch[1])
        const body = await readJsonBody(req)
        const workspaceId = validateWorkspaceId(body.workspaceId)
        const workspace = resolveWorkspace(ctx, workspaceId)
        const result = await commitTicketsTwoPhase(workspace.path, specId, {
          quizConfirmed: body.quizConfirmed === true,
          planMode: body.planMode ?? 'vertical',
          slices: body.slices,
        })
        const snapshot = await rebuildPhytoryIndex(workspace.path, workspaceId)
        return send(res, 201, { ...result, snapshot })
      }

      // GET /specs/:id/readiness
      const readinessMatch = /^\/specs\/([^/]+)\/readiness$/.exec(subpath)
      if (req.method === 'GET' && readinessMatch) {
        const specId = decodeURIComponent(readinessMatch[1])
        const workspaceId = validateWorkspaceId(url.searchParams.get('workspaceId'))
        const workspace = resolveWorkspace(ctx, workspaceId)
        const readiness = await inspectSpecExecutionReadiness(workspace.path, specId)
        return send(res, 200, readiness)
      }

      fail(404, '未找到对应的规格与切片接口')
    } catch (error) {
      if (error instanceof HostRouteError) {
        return send(
          res,
          error.status,
          {
            error: error.message,
            ...(error.code ? { code: error.code } : {}),
            ...(error.details ? error.details : {}),
          },
          error.headers,
        )
      }
      return send(res, 500, { error: '规格与切片编排服务处理失败' })
    }
  }

  return {
    handler,
    prefix,
    dispose() {},
  }
}

export function registerPhytorySpecTickets(ctx, config = {}) {
  const webServer = safeService(ctx, 'webServer')
  if (!webServer || typeof webServer.register !== 'function') {
    return () => {}
  }
  const { handler, prefix, dispose } = createPhytorySpecTicketsHandler(ctx, config)
  const mount = () => {
    const unregister = webServer.register({ kind: 'prefix', path: prefix, handler })
    return () => {
      dispose()
      if (typeof unregister === 'function') unregister()
    }
  }
  if (typeof ctx?.effect === 'function') {
    return ctx.effect(mount, 'phytory spec & tickets orchestration')
  }
  return mount()
}

export { SPEC_TICKETS_API_BASE }
