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
  failHostRoute as fail,
  fence,
  safeService,
  sendJson as send,
  trustedHostSet,
} from './host-utils.mjs'
import { rebuildPhytoryIndex } from './phytory-index.mjs'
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
import { getOrCreateSharedSubagentCoordinator } from './subagents.mjs'

const MAX_JSON_BODY = 1024 * 1024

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

/**
 * Atomically graduate one Fog item (`Not yet specified`) into a numbered Decision Ticket
 * under `.phytory/work/efforts/<slug>/issues/01-<slug>.md` and remove it from `map.md`.
 */
export async function graduateFogItem(workspaceRoot, input) {
  const effortRef = typeof input?.effortId === 'string' && input.effortId.trim()
    ? input.effortId.trim()
    : (typeof input?.effortSlug === 'string' ? input.effortSlug.trim() : '')
  const fogItemId = typeof input?.fogItemId === 'string' ? input.fogItemId.trim() : ''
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
export async function claimDecisionTicketForFreshSession(workspaceRoot, { workItemId, sessionId }) {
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

export function createPhytoryWayfinderHandler(ctx, config = {}) {
  const mountPrefix = typeof config.mountPrefix === 'string' && config.mountPrefix.startsWith('/')
    ? config.mountPrefix.replace(/\/+$/, '')
    : '/thoughtdag'
  const prefix = `${mountPrefix}/api/phytory/wayfinder`
  const trusted = trustedHostSet(config.trustedHosts)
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
      }).then((result) => {
        if (result?.researchPath) meta.researchPath = result.researchPath
      }).catch((err) => {
        meta.error = err instanceof Error ? err.message : String(err)
      })
    } else if (job.status === 'failed' || job.status === 'cancelled') {
      meta.error = job.error ?? (job.status === 'cancelled' ? '子代理已取消' : '子代理执行失败')
    }
  })

  const prepareResearchTicketDispatch = async (workspaceId, workspaceReal, workItemId, extraPrompt = '', preloadedTicket = null) => {
    let ticket = preloadedTicket
    if (!ticket) {
      const truth = await scanPhytoryTruth(workspaceReal)
      ticket = truth.workItems.find(item => item.id === workItemId)
    }
    if (!ticket || ticket.kind !== 'decision') {
      throw new HostRouteError(404, `未找到决策票：${workItemId}`)
    }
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

    await updateWorkItem(workspaceReal, ticket.id, {
      claimedBy: `subagent:${jobId}`,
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

  const dispatchResearchTicket = async (workspaceId, workspaceReal, workItemId, extraPrompt = '') => {
    const prepared = await prepareResearchTicketDispatch(workspaceId, workspaceReal, workItemId, extraPrompt)
    const job = coordinator.enqueue(prepared.enqueueInput)
    return { job, ticketId: prepared.ticketId }
  }

  const handler = async function handlePhytoryWayfinder(req, res) {
    try {
      const url = new URL(req.url ?? '', 'http://localhost')
      const subpath = url.pathname.startsWith(prefix) ? (url.pathname.slice(prefix.length) || '/') : url.pathname
      fence(req, trusted, { requireOriginForNonGet: true })

      // POST /efforts
      if (req.method === 'POST' && subpath === '/efforts') {
        const body = await readJsonBody(req)
        const workspaceId = validateWorkspaceId(body.workspaceId)
        const workspace = resolveWorkspace(ctx, workspaceId)
        const { workspaceReal } = await assertSafeWorkspacePath(workspace.path)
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
        const snapshot = await rebuildPhytoryIndex(workspaceReal, workspaceId)
        return send(res, 201, { effort, tickets, dispatchedJobs, snapshot })
      }

      // POST /fog/graduate
      if (req.method === 'POST' && subpath === '/fog/graduate') {
        const body = await readJsonBody(req)
        const workspaceId = validateWorkspaceId(body.workspaceId)
        const workspace = resolveWorkspace(ctx, workspaceId)
        const { workspaceReal } = await assertSafeWorkspacePath(workspace.path)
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

        const snapshot = await rebuildPhytoryIndex(workspaceReal, workspaceId)
        return send(res, 201, { ...result, dispatchedJob, snapshot })
      }

      // POST /fog/out-of-scope
      if (req.method === 'POST' && subpath === '/fog/out-of-scope') {
        const body = await readJsonBody(req)
        const workspaceId = validateWorkspaceId(body.workspaceId)
        const workspace = resolveWorkspace(ctx, workspaceId)
        const { workspaceReal } = await assertSafeWorkspacePath(workspace.path)
        const result = await moveFogItemToOutOfScope(workspaceReal, body)
        const snapshot = await rebuildPhytoryIndex(workspaceReal, workspaceId)
        return send(res, 200, { ...result, snapshot })
      }

      // POST /tickets/:id/claim
      const claimMatch = /^\/tickets\/([^/]+)\/claim$/.exec(subpath)
      if (req.method === 'POST' && claimMatch) {
        const workItemId = decodeURIComponent(claimMatch[1])
        const body = await readJsonBody(req)
        const workspaceId = validateWorkspaceId(body.workspaceId)
        const workspace = resolveWorkspace(ctx, workspaceId)
        const { workspaceReal } = await assertSafeWorkspacePath(workspace.path)
        const result = await claimDecisionTicketForFreshSession(workspaceReal, {
          workItemId,
          sessionId: body.sessionId,
        })
        const snapshot = await rebuildPhytoryIndex(workspaceReal, workspaceId)
        return send(res, 200, { ...result, snapshot })
      }

      // POST /tickets/:id/dispatch
      const dispatchMatch = /^\/tickets\/([^/]+)\/dispatch$/.exec(subpath)
      if (req.method === 'POST' && dispatchMatch) {
        const workItemId = decodeURIComponent(dispatchMatch[1])
        const body = await readJsonBody(req)
        const workspaceId = validateWorkspaceId(body.workspaceId)
        const workspace = resolveWorkspace(ctx, workspaceId)
        const { workspaceReal } = await assertSafeWorkspacePath(workspace.path)
        const dispatched = await dispatchResearchTicket(workspaceId, workspaceReal, workItemId, body.prompt)
        const snapshot = await rebuildPhytoryIndex(workspaceReal, workspaceId)
        return send(res, 202, { ...dispatched, stats: coordinator.stats(), snapshot })
      }

      // GET /efforts/:id/readiness
      const readinessMatch = /^\/efforts\/([^/]+)\/readiness$/.exec(subpath)
      if (req.method === 'GET' && readinessMatch) {
        const effortId = decodeURIComponent(readinessMatch[1])
        const workspaceId = validateWorkspaceId(url.searchParams.get('workspaceId'))
        const workspace = resolveWorkspace(ctx, workspaceId)
        const readiness = await inspectEffortReadiness(workspace.path, effortId)
        return send(res, 200, readiness)
      }

      // GET /jobs
      if (req.method === 'GET' && subpath === '/jobs') {
        const effortSlug = url.searchParams.get('effortSlug')?.trim() || null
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
        return send(res, 200, { jobs, stats: coordinator.stats() })
      }

      fail(404, '未找到对应的探索地图接口')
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
      return send(res, 500, { error: '探索地图编排服务处理失败' })
    }
  }

  return {
    handler,
    prefix,
    coordinator,
    dispose() {
      unsubscribe()
      trackedJobs.clear()
    },
  }
}

export function registerPhytoryWayfinder(ctx, config = {}) {
  const webServer = safeService(ctx, 'webServer')
  if (!webServer || typeof webServer.register !== 'function') {
    return () => {}
  }
  const { handler, prefix, dispose } = createPhytoryWayfinderHandler(ctx, config)
  const mount = () => {
    const unregister = webServer.register({ kind: 'prefix', path: prefix, handler })
    return () => {
      dispose()
      if (typeof unregister === 'function') unregister()
    }
  }
  if (typeof ctx?.effect === 'function') {
    return ctx.effect(mount, 'phytory wayfinder exploration map orchestration')
  }
  return mount()
}

export { WAYFINDER_API_BASE }
