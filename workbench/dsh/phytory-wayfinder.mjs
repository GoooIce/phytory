/**
 * Host Wayfinder Exploration Map orchestration, atomic Fog graduation/out-of-scope,
 * Fresh-session single-ticket claim discipline, and concurrent queued Fresh subagent
 * dispatch for `research` / AFK `task` tickets (Spec #33, Ticket #39; shared with #40).
 *
 * Mounts `/thoughtdag/api/phytory/wayfinder/*`:
 *   - POST /thoughtdag/api/phytory/wayfinder/efforts
 *   - POST /thoughtdag/api/phytory/wayfinder/fog/graduate
 *   - POST /thoughtdag/api/phytory/wayfinder/fog/out-of-scope
 *   - POST /thoughtdag/api/phytory/wayfinder/tickets/:id/claim
 *   - POST /thoughtdag/api/phytory/wayfinder/tickets/:id/dispatch
 *   - GET  /thoughtdag/api/phytory/wayfinder/efforts/:id/readiness
 *   - GET  /thoughtdag/api/phytory/wayfinder/jobs
 */
import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { serializeMarkdownFrontmatter } from '../../packages/workbench-protocols/src/frontmatter.mjs'
import {
  MAX_NON_RESEARCH_TICKETS_PER_SESSION,
  WAYFINDER_API_BASE,
  canDispatchDecisionViaSubagent,
  isValidDecisionType,
  normalizeDecisionsSoFar,
  resolveDecisionExecutionMode,
  syncWayfinderMapBodySections,
} from '../../packages/workbench-protocols/src/phytory-wayfinder-contract.mjs'
import {
  WORK_ITEM_ID_RE,
  slugifyWorkItemTitle,
} from '../../packages/workbench-protocols/src/phytory-work-contract.mjs'
import {
  HostRouteError,
  createDualTransportHandlers,
  hostJsonResponse,
  normalizeMountPrefix,
} from './host-utils.mjs'
import {
  assertSafeWorkspacePath,
  atomicWriteText,
  createWorkItem,
  initPhytoryWorkspace,
  isPhytoryInitialized,
  scanPhytoryTruth,
  updateWorkItem,
  withSerialLock,
} from './phytory-store.mjs'
import { getOrCreatePhytoryWorkspaceHub } from './phytory-workspace-hub.mjs'
import { getOrCreateSharedSubagentCoordinator } from './subagents.mjs'

const MAX_JSON_BODY = 1024 * 1024
const WAYFINDER_ROUTE_BASE = '/api/phytory/wayfinder'

function normalizeItemList(raw, prefix) {
  if (!Array.isArray(raw)) return []
  const out = []
  for (let i = 0; i < raw.length; i += 1) {
    const entry = raw[i]
    if (typeof entry === 'string' && entry.trim()) {
      out.push({ id: `${prefix}-${i + 1}`, text: entry.trim() })
    } else if (entry && typeof entry === 'object' && typeof entry.text === 'string' && entry.text.trim()) {
      out.push({
        id: typeof entry.id === 'string' && entry.id.trim() ? entry.id.trim() : `${prefix}-${i + 1}`,
        text: entry.text.trim(),
      })
    }
  }
  return out
}

function findEffort(truth, effortIdOrSlug) {
  return truth.workItems.find(
    item => item.kind === 'effort' && (item.id === effortIdOrSlug || item.slug === effortIdOrSlug),
  ) ?? null
}

/**
 * Inspect a Wayfinder effort's readiness for downstream `/to-spec` (Ticket #40 seam).
 */
export async function inspectEffortReadiness(workspaceRoot, effortIdOrSlug) {
  const truth = await scanPhytoryTruth(workspaceRoot)
  const effort = findEffort(truth, effortIdOrSlug)
  if (!effort) {
    throw new HostRouteError(404, `未找到对应的探索地图：${effortIdOrSlug}`)
  }
  const tickets = truth.workItems.filter(
    item => item.kind === 'decision' && (item.parentId === effort.id || item.parentSlug === effort.slug),
  )
  const openTickets = tickets.filter(item => item.state === 'open')
  const resolvedTickets = tickets.filter(item => item.state === 'resolved')
  const outOfScopeTickets = tickets.filter(item => item.state === 'out_of_scope')
  const researchPaths = resolvedTickets
    .map(item => item.researchPath)
    .filter(p => typeof p === 'string' && p.length > 0)

  return {
    effort,
    tickets,
    openTickets,
    resolvedTickets,
    outOfScopeTickets,
    researchPaths,
    decisionsSoFar: effort.decisionsSoFar ?? [],
    fogItems: effort.fogItems ?? [],
    outOfScopeItems: effort.outOfScopeItems ?? [],
    readyForFullSpec: openTickets.length === 0 && (effort.fogItems?.length ?? 0) === 0,
  }
}

/**
 * Atomically create a Wayfinder Exploration Map (`map.md`) plus optional initial decision tickets.
 */
export async function createWayfinderEffort(workspaceRoot, input) {
  if (!isPhytoryInitialized(workspaceRoot)) {
    await initPhytoryWorkspace(workspaceRoot)
  }
  const title = typeof input?.title === 'string' ? input.title.trim() : ''
  if (!title) throw new HostRouteError(400, '探索地图标题不能为空')

  const destination = typeof input?.destination === 'string' ? input.destination.trim() : ''
  const fogItems = normalizeItemList(input?.fogItems, 'fog')
  const outOfScopeItems = normalizeItemList(input?.outOfScopeItems, 'oos')
  const decisionsSoFar = normalizeDecisionsSoFar(input?.decisionsSoFar)
  const body = syncWayfinderMapBodySections(typeof input?.body === 'string' ? input.body : '', {
    destination,
    decisionsSoFar,
    fogItems,
    outOfScopeItems,
  })

  const effort = await createWorkItem(workspaceRoot, {
    kind: 'effort',
    title,
    ...(typeof input?.slug === 'string' && input.slug.trim() ? { slug: input.slug.trim() } : {}),
    destination,
    fogItems,
    outOfScopeItems,
    decisionsSoFar,
    body,
  })

  const tickets = []
  const initialTickets = Array.isArray(input?.initialTickets) ? input.initialTickets : []
  for (const spec of initialTickets) {
    if (!spec || typeof spec !== 'object' || typeof spec.title !== 'string' || !spec.title.trim()) continue
    const decisionType = isValidDecisionType(spec.decisionType) ? spec.decisionType : 'grilling'
    const executionMode = resolveDecisionExecutionMode(decisionType, spec.executionMode)
    const ticket = await createWorkItem(workspaceRoot, {
      kind: 'decision',
      title: spec.title.trim(),
      parentSlug: effort.slug,
      parentId: effort.id,
      decisionType,
      executionMode,
      blockedBy: Array.isArray(spec.blockedBy) ? spec.blockedBy : [],
      body: typeof spec.body === 'string' && spec.body.trim()
        ? spec.body
        : `## 决策问题\n\n${spec.title.trim()}\n`,
    })
    tickets.push(ticket)
  }

  return { effort, tickets }
}

function assertOptionalExpectedEtag(item, expectedEtag) {
  if (typeof expectedEtag !== 'string' || !expectedEtag || !item?.etag || expectedEtag === item.etag) {
    return
  }
  const err = new HostRouteError(409, '磁盘文件已被外部修改，请先处理冲突')
  err.code = 'ETAG_CONFLICT'
  err.details = {
    code: 'ETAG_CONFLICT',
    workItemId: item.id,
    relativePath: item.relativePath,
    expectedEtag,
    diskEtag: item.etag,
    diskTitle: item.title,
    diskBody: item.body,
    diskState: item.state,
    diskClaimedBy: item.claimedBy ?? null,
  }
  throw err
}

/**
 * Atomically graduate one Fog item (`Not yet specified`) into a numbered Decision Ticket
 * under `.phytory/work/efforts/<slug>/issues/01-<slug>.md` and remove it from `map.md`.
 */
export async function graduateFogItem(workspaceRoot, input) {
  const effortRef = typeof input?.effortId === 'string' && input.effortId.trim()
    ? input.effortId.trim()
    : (typeof input?.effortSlug === 'string' ? input.effortSlug.trim() : '')
  const fogItemId = typeof input?.fogItemId === 'string' ? input.fogItemId.trim() : ''
  const expectedEtag = typeof input?.expectedEtag === 'string' && input.expectedEtag.trim()
    ? input.expectedEtag.trim()
    : undefined
  if (!effortRef || !fogItemId) {
    throw new HostRouteError(400, '迷雾毕业需要提供 effortId 和 fogItemId')
  }

  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot)
  return withSerialLock(`wayfinder-effort:${workspaceReal}:${effortRef}`, async () => {
    const truth = await scanPhytoryTruth(workspaceReal)
    const effort = findEffort(truth, effortRef)
    if (!effort) {
      throw new HostRouteError(404, `未找到对应的探索地图：${effortRef}`)
    }
    assertOptionalExpectedEtag(effort, expectedEtag)
    const fogList = Array.isArray(effort.fogItems) ? [...effort.fogItems] : []
    const targetIdx = fogList.findIndex(item => item.id === fogItemId)
    if (targetIdx < 0) {
      throw new HostRouteError(404, `探索地图迷雾区中未找到条目：${fogItemId}`)
    }

    const [graduatedFog] = fogList.splice(targetIdx, 1)
    const decisionType = isValidDecisionType(input?.decisionType) ? input.decisionType : 'grilling'
    const executionMode = resolveDecisionExecutionMode(decisionType, input?.executionMode)
    const ticketTitle = typeof input?.title === 'string' && input.title.trim()
      ? input.title.trim()
      : graduatedFog.text

    const ticket = await createWorkItem(workspaceReal, {
      kind: 'decision',
      title: ticketTitle,
      parentSlug: effort.slug,
      parentId: effort.id,
      decisionType,
      executionMode,
      blockedBy: Array.isArray(input?.blockedBy) ? input.blockedBy : [],
      body: typeof input?.body === 'string' && input.body.trim()
        ? input.body
        : `## 背景\n\n由探索地图「${effort.title}」迷雾区毕业生成：${graduatedFog.text}\n`,
    })

    const nextBody = syncWayfinderMapBodySections(effort.body, {
      destination: effort.destination,
      decisionsSoFar: effort.decisionsSoFar ?? [],
      fogItems: fogList,
      outOfScopeItems: effort.outOfScopeItems ?? [],
    })
    const updatedEffort = await updateWorkItem(workspaceReal, effort.id, {
      ...(expectedEtag ? { expectedEtag } : {}),
      fogItems: fogList,
      body: nextBody,
    })

    return { effort: updatedEffort, ticket, graduatedFog }
  })
}

/**
 * Atomically move one Fog item from `Not yet specified` into `Out of scope`.
 */
export async function moveFogItemToOutOfScope(workspaceRoot, input) {
  const effortRef = typeof input?.effortId === 'string' && input.effortId.trim()
    ? input.effortId.trim()
    : (typeof input?.effortSlug === 'string' ? input.effortSlug.trim() : '')
  const fogItemId = typeof input?.fogItemId === 'string' ? input.fogItemId.trim() : ''
  const expectedEtag = typeof input?.expectedEtag === 'string' && input.expectedEtag.trim()
    ? input.expectedEtag.trim()
    : undefined
  if (!effortRef || !fogItemId) {
    throw new HostRouteError(400, '划入超出范围需要提供 effortId 和 fogItemId')
  }

  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot)
  return withSerialLock(`wayfinder-effort:${workspaceReal}:${effortRef}`, async () => {
    const truth = await scanPhytoryTruth(workspaceReal)
    const effort = findEffort(truth, effortRef)
    if (!effort) {
      throw new HostRouteError(404, `未找到对应的探索地图：${effortRef}`)
    }
    assertOptionalExpectedEtag(effort, expectedEtag)
    const fogList = Array.isArray(effort.fogItems) ? [...effort.fogItems] : []
    const targetIdx = fogList.findIndex(item => item.id === fogItemId)
    if (targetIdx < 0) {
      throw new HostRouteError(404, `探索地图迷雾区中未找到条目：${fogItemId}`)
    }
    const [moved] = fogList.splice(targetIdx, 1)
    const oosList = Array.isArray(effort.outOfScopeItems) ? [...effort.outOfScopeItems] : []
    const reason = typeof input?.reason === 'string' && input.reason.trim() ? `（${input.reason.trim()}）` : ''
    oosList.push({
      id: `oos-${moved.id}`,
      text: `${moved.text}${reason}`,
    })
    const nextBody = syncWayfinderMapBodySections(effort.body, {
      destination: effort.destination,
      decisionsSoFar: effort.decisionsSoFar ?? [],
      fogItems: fogList,
      outOfScopeItems: oosList,
    })
    const updatedEffort = await updateWorkItem(workspaceReal, effort.id, {
      ...(expectedEtag ? { expectedEtag } : {}),
      fogItems: fogList,
      outOfScopeItems: oosList,
      body: nextBody,
    })
    return { effort: updatedEffort, movedFog: moved }
  })
}

/**
 * Enforce strict "1 ticket = 1 Fresh top-level session" claim discipline for
 * `grilling`, `prototype`, and HITL `task` decision tickets, persisting `claimed_by`.
 */
export async function claimDecisionTicketForFreshSession(workspaceRoot, { workItemId, sessionId, expectedEtag }) {
  if (!WORK_ITEM_ID_RE.test(String(workItemId ?? ''))) {
    throw new HostRouteError(400, '无效的决策票 ID')
  }
  const cleanSessionId = typeof sessionId === 'string' ? sessionId.trim() : ''
  if (!cleanSessionId) {
    throw new HostRouteError(400, '认领决策票需要绑定独立的 Fresh 会话标识（sessionId）')
  }

  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot)
  return withSerialLock(`wayfinder-claim:${workspaceReal}`, async () => {
    const truth = await scanPhytoryTruth(workspaceReal)
    const ticket = truth.workItems.find(item => item.id === workItemId)
    if (!ticket || ticket.kind !== 'decision') {
      throw new HostRouteError(404, `未找到决策票：${workItemId}`)
    }
    assertOptionalExpectedEtag(ticket, expectedEtag)
    if (ticket.state !== 'open') {
      throw new HostRouteError(409, `决策票 ${workItemId} 当前状态为 ${ticket.state}，不能重复认领`)
    }

    const claimTag = cleanSessionId.startsWith('session:') ? cleanSessionId : `session:${cleanSessionId}`
    if (ticket.claimedBy && ticket.claimedBy !== claimTag) {
      const err = new HostRouteError(409, `决策票 ${workItemId} 已被 ${ticket.claimedBy} 认领`)
      err.code = 'TICKET_ALREADY_CLAIMED'
      throw err
    }

    // Single-session cap: a top-level session can claim/close at most 1 non-research decision ticket.
    const decisionType = ticket.decisionType ?? 'grilling'
    if (decisionType !== 'research') {
      const otherNonResearchBySameSession = truth.workItems.filter(item =>
        item.kind === 'decision'
        && item.id !== ticket.id
        && (item.decisionType ?? 'grilling') !== 'research'
        && item.claimedBy === claimTag,
      )
      if (otherNonResearchBySameSession.length >= MAX_NON_RESEARCH_TICKETS_PER_SESSION) {
        const occupied = otherNonResearchBySameSession[0]
        const err = new HostRouteError(
          409,
          `当前会话（${claimTag}）已认领非调研决策票 ${occupied.id}「${occupied.title}」。按单票一 Fresh 会话原则，请新开 Fresh 顶层会话再认领「${ticket.title}」。`,
        )
        err.code = 'SESSION_TICKET_LIMIT'
        err.details = {
          code: 'SESSION_TICKET_LIMIT',
          occupiedWorkItemId: occupied.id,
          sessionId: cleanSessionId,
        }
        throw err
      }
    }

    const updated = await updateWorkItem(workspaceReal, ticket.id, {
      ...(expectedEtag ? { expectedEtag } : {}),
      claimedBy: claimTag,
    })
    return { ticket: updated }
  })
}

async function finalizeResearchSubagentResult(workspaceReal, { effortSlug, effortId, workItemId, job }) {
  return withSerialLock(`wayfinder-effort:${workspaceReal}:${effortSlug}`, async () => {
    const truth = await scanPhytoryTruth(workspaceReal)
    const ticket = truth.workItems.find(item => item.id === workItemId)
    if (!ticket) return null

    const researchDirParts = ['.phytory', 'work', 'efforts', effortSlug, 'research']
    const { targetPath: researchDir } = await assertSafeWorkspacePath(workspaceReal, researchDirParts)
    await mkdir(researchDir, { recursive: true, mode: 0o755 })

    const baseSlug = slugifyWorkItemTitle(ticket.title, ticket.id)
    let reportFileName = `${baseSlug}.md`
    let seq = 2
    while (existsSync(join(researchDir, reportFileName))) {
      reportFileName = `${baseSlug}-${seq}.md`
      seq += 1
    }

    const rawResult = job.result && typeof job.result === 'object' ? job.result : {}
    const summary = typeof rawResult.summary === 'string' && rawResult.summary.trim()
      ? rawResult.summary.trim()
      : `子代理已完成「${ticket.title}」调研并沉淀报告。`
    const reportBody = typeof rawResult.reportMarkdown === 'string' && rawResult.reportMarkdown.trim()
      ? rawResult.reportMarkdown.trim()
      : `# ${ticket.title}\n\n${summary}\n`

    const reportRelParts = [...researchDirParts, reportFileName]
    const reportRelPath = reportRelParts.join('/')
    const reportDoc = serializeMarkdownFrontmatter(
      {
        title: ticket.title,
        work_item_id: ticket.id,
        effort_slug: effortSlug,
        decision_type: ticket.decisionType ?? 'research',
        subagent_job_id: job.id,
        ...(job.sessionId ? { subagent_session_id: job.sessionId } : {}),
        generated_at: new Date().toISOString(),
      },
      reportBody,
    )
    await atomicWriteText(workspaceReal, reportRelParts, reportDoc)

    const updatedTicketBody = [
      ticket.body.trim(),
      '',
      '## 调研结论与报告指针',
      '',
      `- 结论摘要：${summary}`,
      `- 调研报告：\`${reportRelPath}\``,
    ].filter((line, idx) => !(idx === 0 && line === '')).join('\n')

    const updatedTicket = await updateWorkItem(workspaceReal, ticket.id, {
      state: 'resolved',
      researchPath: reportRelPath,
      body: updatedTicketBody,
    })

    // Backfill `Decisions so far` in `map.md`
    const latestTruth = await scanPhytoryTruth(workspaceReal)
    const effort = findEffort(latestTruth, effortId || effortSlug)
    let updatedEffort = null
    if (effort) {
      const nextDecisions = normalizeDecisionsSoFar([
        ...(effort.decisionsSoFar ?? []),
        {
          workItemId: ticket.id,
          title: ticket.title,
          decisionType: ticket.decisionType ?? 'research',
          summary,
          researchPath: reportRelPath,
          resolvedAt: new Date().toISOString(),
        },
      ])
      const nextMapBody = syncWayfinderMapBodySections(effort.body, {
        destination: effort.destination,
        decisionsSoFar: nextDecisions,
        fogItems: effort.fogItems ?? [],
        outOfScopeItems: effort.outOfScopeItems ?? [],
      })
      updatedEffort = await updateWorkItem(workspaceReal, effort.id, {
        decisionsSoFar: nextDecisions,
        body: nextMapBody,
      })
    }

    return {
      ticket: updatedTicket,
      effort: updatedEffort,
      researchPath: reportRelPath,
    }
  })
}

function buildPhytoryWayfinderRuntime(ctx, config = {}) {
  const mountPrefix = normalizeMountPrefix(config.mountPrefix)
  const prefix = `${mountPrefix}${WAYFINDER_ROUTE_BASE}`
  const hub = getOrCreatePhytoryWorkspaceHub(ctx, config)
  const coordinator = getOrCreateSharedSubagentCoordinator(ctx, config)
  const trackedJobs = new Map() // jobId -> { workItemId, effortId, effortSlug, workspaceId, workspaceReal, researchPath, status }

  const unsubscribe = coordinator.subscribe((job) => {
    const meta = trackedJobs.get(job.id)
    if (!meta) return
    meta.status = job.status
    if (job.status === 'completed' && !meta.finalized) {
      meta.finalized = true
      void finalizeResearchSubagentResult(meta.workspaceReal, {
        effortSlug: meta.effortSlug,
        effortId: meta.effortId,
        workItemId: meta.workItemId,
        job,
      }).then(async (result) => {
        if (result?.researchPath) meta.researchPath = result.researchPath
        if (result) {
          await hub.refreshAndBroadcast(meta.workspaceId, meta.workspaceReal, { reclaimLeases: false })
        }
      }).catch((err) => {
        meta.error = err instanceof Error ? err.message : String(err)
      })
    } else if (job.status === 'failed' || job.status === 'cancelled') {
      meta.error = job.error ?? (job.status === 'cancelled' ? '子代理已取消' : '子代理执行失败')
    }
  })

  const prepareResearchTicketDispatch = async (workspaceId, workspaceReal, workItemId, extraPrompt = '', preloadedTicket = null, expectedEtag = undefined) => {
    let ticket = preloadedTicket
    if (!ticket) {
      const truth = await scanPhytoryTruth(workspaceReal)
      ticket = truth.workItems.find(item => item.id === workItemId)
    }
    if (!ticket || ticket.kind !== 'decision') {
      throw new HostRouteError(404, `未找到决策票：${workItemId}`)
    }
    assertOptionalExpectedEtag(ticket, expectedEtag)
    const decisionType = ticket.decisionType ?? 'grilling'
    const executionMode = resolveDecisionExecutionMode(decisionType, ticket.executionMode)
    if (!canDispatchDecisionViaSubagent(decisionType, executionMode)) {
      const err = new HostRouteError(
        403,
        `决策票「${ticket.title}」属于 ${decisionType}（${executionMode}），必须由用户单票新开 Fresh 顶层会话推进，禁止静默派发后台子代理。`,
      )
      err.code = 'REQUIRES_FRESH_TOP_LEVEL_SESSION'
      throw err
    }
    if (!ticket.parentSlug) {
      throw new HostRouteError(400, `决策票 ${ticket.id} 未归属探索地图，无法确定调研报告目录`)
    }

    const jobPrompt = [
      `请以 Fresh-Window 只读调研子代理身份执行决策票「${ticket.title}」（${ticket.id}）。`,
      '遵守子代理约束：不要直接向人类提问；核查一手源码或文档并给出结构化调研报告与明确结论摘要。',
      ticket.body ? `\n背景与问题：\n${ticket.body}` : '',
      extraPrompt ? `\n补充指令：\n${extraPrompt}` : '',
    ].filter(Boolean).join('\n')

    const jobId = `wf-${ticket.id}-${Date.now().toString(36)}`
    await updateWorkItem(workspaceReal, ticket.id, {
      ...(expectedEtag ? { expectedEtag } : {}),
      claimedBy: `subagent:${jobId}`,
    })

    trackedJobs.set(jobId, {
      jobId,
      workItemId: ticket.id,
      effortId: ticket.parentId ?? null,
      effortSlug: ticket.parentSlug,
      workspaceId,
      workspaceReal,
      status: 'queued',
      finalized: false,
      researchPath: null,
      error: null,
    })

    return {
      ticketId: ticket.id,
      enqueueInput: {
        id: jobId,
        lane: 'foreground',
        skill: decisionType === 'research' ? 'research' : undefined,
        callerSkill: 'wayfinder',
        workspaceId,
        cwd: workspaceReal,
        prompt: jobPrompt,
        metadata: {
          workItemId: ticket.id,
          effortSlug: ticket.parentSlug,
          ticketTitle: ticket.title,
          decisionType,
        },
      },
    }
  }

  const dispatchResearchTicket = async (workspaceId, workspaceReal, workItemId, extraPrompt = '', expectedEtag = undefined) => {
    const prepared = await prepareResearchTicketDispatch(workspaceId, workspaceReal, workItemId, extraPrompt, null, expectedEtag)
    const job = coordinator.enqueue(prepared.enqueueInput)
    return { job, ticketId: prepared.ticketId }
  }

  const routes = [
    {
      path: '/efforts',
      methods: ['POST'],
      requestBody: 'buffered',
      label: 'phytory wayfinder create effort',
      async handle({ readBody }) {
        const body = await readBody()
        const { workspaceId, workspacePath } = hub.resolveHttpWorkspace(body.workspaceId)
        const { workspaceReal } = await assertSafeWorkspacePath(workspacePath)
        const { effort, tickets } = await createWayfinderEffort(workspaceReal, body)

        const dispatchedJobs = []
        if (body.autoDispatch !== false) {
          const eligibleTickets = tickets.filter(
            ticket => ticket.blockedBy.length === 0 && canDispatchDecisionViaSubagent(ticket.decisionType, ticket.executionMode),
          )
          const preparedBatch = await Promise.all(
            eligibleTickets.map(ticket => prepareResearchTicketDispatch(workspaceId, workspaceReal, ticket.id, '', ticket)),
          )
          for (const prepared of preparedBatch) {
            dispatchedJobs.push(coordinator.enqueue(prepared.enqueueInput))
          }
        }
        const snapshot = await hub.refreshAndBroadcast(workspaceId, workspaceReal, { reclaimLeases: false })
        return hostJsonResponse({ effort, tickets, dispatchedJobs, snapshot }, 201)
      },
    },
    {
      path: '/fog/graduate',
      methods: ['POST'],
      requestBody: 'buffered',
      label: 'phytory wayfinder graduate fog',
      async handle({ readBody }) {
        const body = await readBody()
        const { workspaceId, workspacePath } = hub.resolveHttpWorkspace(body.workspaceId)
        const { workspaceReal } = await assertSafeWorkspacePath(workspacePath)
        const result = await graduateFogItem(workspaceReal, body)

        let dispatchedJob = null
        if (
          body.autoDispatch !== false
          && result.ticket.blockedBy.length === 0
          && canDispatchDecisionViaSubagent(result.ticket.decisionType, result.ticket.executionMode)
        ) {
          const dispatched = await dispatchResearchTicket(workspaceId, workspaceReal, result.ticket.id)
          dispatchedJob = dispatched.job
        }

        const snapshot = await hub.refreshAndBroadcast(workspaceId, workspaceReal, { reclaimLeases: false })
        return hostJsonResponse({ ...result, dispatchedJob, snapshot }, 201)
      },
    },
    {
      path: '/fog/out-of-scope',
      methods: ['POST'],
      requestBody: 'buffered',
      label: 'phytory wayfinder fog out of scope',
      async handle({ readBody }) {
        const body = await readBody()
        const { workspaceId, workspacePath } = hub.resolveHttpWorkspace(body.workspaceId)
        const { workspaceReal } = await assertSafeWorkspacePath(workspacePath)
        const result = await moveFogItemToOutOfScope(workspaceReal, body)
        const snapshot = await hub.refreshAndBroadcast(workspaceId, workspaceReal, { reclaimLeases: false })
        return { ...result, snapshot }
      },
    },
    {
      path: '/tickets/:id/claim',
      methods: ['POST'],
      label: 'phytory wayfinder claim ticket',
      async handle({ params, readBody }) {
        const body = await readBody()
        const { workspaceId, workspacePath } = hub.resolveHttpWorkspace(body.workspaceId)
        const { workspaceReal } = await assertSafeWorkspacePath(workspacePath)
        const result = await claimDecisionTicketForFreshSession(workspaceReal, {
          workItemId: params.id,
          sessionId: body.sessionId,
          ...(typeof body.expectedEtag === 'string' && body.expectedEtag ? { expectedEtag: body.expectedEtag } : {}),
        })
        const snapshot = await hub.refreshAndBroadcast(workspaceId, workspaceReal, { reclaimLeases: false })
        return { ...result, snapshot }
      },
    },
    {
      path: '/tickets/:id/dispatch',
      methods: ['POST'],
      label: 'phytory wayfinder dispatch ticket',
      async handle({ params, readBody }) {
        const body = await readBody()
        const { workspaceId, workspacePath } = hub.resolveHttpWorkspace(body.workspaceId)
        const { workspaceReal } = await assertSafeWorkspacePath(workspacePath)
        const dispatched = await dispatchResearchTicket(
          workspaceId,
          workspaceReal,
          params.id,
          body.prompt,
          typeof body.expectedEtag === 'string' && body.expectedEtag ? body.expectedEtag : undefined,
        )
        const snapshot = await hub.refreshAndBroadcast(workspaceId, workspaceReal, { reclaimLeases: false })
        return hostJsonResponse({ ...dispatched, stats: coordinator.stats(), snapshot }, 202)
      },
    },
    {
      path: '/efforts/:id/readiness',
      methods: ['GET'],
      label: 'phytory wayfinder effort readiness',
      async handle({ params, searchParams }) {
        const { workspacePath } = hub.resolveHttpWorkspace(searchParams.get('workspaceId'))
        return inspectEffortReadiness(workspacePath, params.id)
      },
    },
    {
      path: '/jobs',
      methods: ['GET'],
      label: 'phytory wayfinder jobs',
      handle({ searchParams }) {
        const effortSlug = searchParams.get('effortSlug')?.trim() || null
        const jobs = [...trackedJobs.values()]
          .filter(j => !effortSlug || j.effortSlug === effortSlug)
          .map(j => ({
            jobId: j.jobId,
            workItemId: j.workItemId,
            effortId: j.effortId,
            effortSlug: j.effortSlug,
            status: j.status,
            researchPath: j.researchPath,
            error: j.error,
          }))
        return { jobs, stats: coordinator.stats() }
      },
    },
  ]

  const dispose = () => {
    unsubscribe()
    trackedJobs.clear()
  }

  return {
    hub,
    prefix,
    coordinator,
    dispose,
    options: {
      basePath: WAYFINDER_ROUTE_BASE,
      routes,
      mountPrefix: config.mountPrefix,
      trustedHosts: config.trustedHosts,
      maxBodyBytes: MAX_JSON_BODY,
      notFoundMessage: '未找到对应的探索地图接口',
      onUnexpectedError: () => ({ status: 500, body: { error: '探索地图编排服务处理失败' } }),
      webServerLabel: 'phytory wayfinder exploration map orchestration',
    },
  }
}

export function createPhytoryWayfinderHandler(ctx, config = {}) {
  const { prefix, coordinator, dispose, options } = buildPhytoryWayfinderRuntime(ctx, config)
  const { nodeHandler, fetchHandler } = createDualTransportHandlers(options)
  return {
    handler: nodeHandler,
    fetchHandler,
    prefix,
    coordinator,
    dispose,
  }
}

export function registerPhytoryWayfinder(ctx, config = {}) {
  const { hub, dispose, options } = buildPhytoryWayfinderRuntime(ctx, config)
  const mounted = hub.mountRouteModule({
    ...options,
    extraDisposers: [dispose],
  })
  return mounted.dispose
}

export { WAYFINDER_API_BASE }
