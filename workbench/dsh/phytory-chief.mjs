/**
 * Host HTTP routes & durable Wiki / runtime Chief state facade for `/chief-of-staff`
 * (Spec #33, Ticket #48; exports shared Wiki & Decision Brief helpers reused by Ticket #50).
 *
 * Mounts at `/thoughtdag/api/phytory-chief/*`.
 * Enforces:
 *   - Pinned workspace-level singleton Chief + optional per-map topic chiefs sharing `.phytory/wiki/`
 *   - Excluded from blocking work-item DAG (runtime state under `.phytory/runtime/chief/`)
 *   - Mandatory `.phytory/wiki/index.md` read before decisions/delegation
 *   - Auto-delegates ONLY read-only AFK tasks (`fact-research`, `wiki-lint`, `retro-readonly`),
 *     returning compact Brief-first `decision-brief/1`
 *   - Gates all write actions, `After friction` improvements, retro writeback, `user-only` skills,
 *     and recurring schedule proposals (routing to `/loop-me` or `/software-factory`) behind explicit human click
 *   - Smart Zone over-threshold (`>= 150k`) one-click "Wiki digest + `/handoff` rolling continuation"
 *   - Strictly isolated from the append-only human & hypothesis ledgers (ADR-0002)
 */
import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  parseMarkdownFrontmatter,
  serializeMarkdownFrontmatter,
} from '../../packages/workbench-protocols/src/frontmatter.mjs'
import {
  buildWikiDigestEntry,
  createDecisionBrief,
  evaluateChiefActionPolicy,
  mapChiefNodeId,
  phytoryChiefBasePath,
  shouldAutoTriggerReadonlyRetro,
  workspaceChiefNodeId,
} from '../../packages/workbench-protocols/src/phytory-chief-contract.mjs'
import { redactSensitiveText } from '../../packages/workbench-protocols/src/phytory-handoff-contract.mjs'
import { SLUG_RE, slugifyWorkItemTitle } from '../../packages/workbench-protocols/src/phytory-work-contract.mjs'
import {
  HostRouteError,
  failHostRoute as fail,
  fence,
  safeService,
  sendJson as send,
  trustedHostSet,
} from './host-utils.mjs'
import {
  createRuntimeHandoffPacket,
  launchFreshHandoffSession,
} from './phytory-handoff.mjs'
import {
  assertSafeWorkspacePath,
  atomicWriteText,
  getWorkspaceGitInfo,
  initPhytoryWorkspace,
  isPhytoryInitialized,
  scanPhytoryTruth,
  withSerialLock,
} from './phytory-store.mjs'

const MAX_JSON_BODY = 1024 * 1024
const CHIEF_RUNTIME_STATE_PARTS = ['.phytory', 'runtime', 'chief', 'state.json']
const WIKI_INDEX_PARTS = ['.phytory', 'wiki', 'index.md']
const MAX_BRIEFS = 40
const MAX_PROPOSALS = 40
const MAX_SESSION_HISTORY = 24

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

function defaultChiefRecord({ scope, workspaceId, effortSlug = null, title = null }) {
  const cleanEffort = scope === 'map' && typeof effortSlug === 'string' && effortSlug.trim()
    ? effortSlug.trim()
    : null
  const nodeId = scope === 'map' && cleanEffort
    ? mapChiefNodeId(workspaceId, cleanEffort)
    : workspaceChiefNodeId(workspaceId)
  const chiefId = scope === 'map' && cleanEffort
    ? `chief-map-${cleanEffort}`
    : 'chief-workspace'
  return {
    chiefId,
    nodeId,
    scope: scope === 'map' && cleanEffort ? 'map' : 'workspace',
    workspaceId,
    effortSlug: cleanEffort,
    title: typeof title === 'string' && title.trim()
      ? title.trim()
      : (cleanEffort ? `课题主控 · ${cleanEffort}` : '工作区主控台'),
    sessionId: null,
    tokenCount: 0,
    wikiIndexPath: '.phytory/wiki/index.md',
    wikiIndexReadAt: null,
    wikiPageCount: 0,
    staleWikiCount: 0,
    completedSubagentCount: 0,
    briefs: [],
    proposals: [],
    sessionHistory: [],
    updatedAt: new Date().toISOString(),
  }
}

async function readChiefStore(workspacePath, workspaceId) {
  const { workspaceReal, targetPath } = await assertSafeWorkspacePath(workspacePath, CHIEF_RUNTIME_STATE_PARTS)
  if (!existsSync(targetPath)) {
    return {
      workspaceReal,
      state: {
        version: 1,
        workspaceId,
        workspaceChief: null,
        mapChiefs: {},
      },
    }
  }
  try {
    const raw = await readFile(targetPath, 'utf8')
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === 'object') {
      return {
        workspaceReal,
        state: {
          version: 1,
          workspaceId,
          workspaceChief: parsed.workspaceChief ?? null,
          mapChiefs: parsed.mapChiefs && typeof parsed.mapChiefs === 'object' ? parsed.mapChiefs : {},
        },
      }
    }
  } catch {
    // Runtime cache is rebuildable; recover cleanly if corrupted.
  }
  return {
    workspaceReal,
    state: {
      version: 1,
      workspaceId,
      workspaceChief: null,
      mapChiefs: {},
    },
  }
}

async function saveChiefStore(workspaceReal, state) {
  await atomicWriteText(workspaceReal, CHIEF_RUNTIME_STATE_PARTS, JSON.stringify(state, null, 2))
}

function getOrCreateTargetChief(storeState, { workspaceId, scope = 'workspace', effortSlug = null, title = null }) {
  if (scope === 'map' && typeof effortSlug === 'string' && effortSlug.trim()) {
    const slug = effortSlug.trim()
    if (!SLUG_RE.test(slug)) fail(400, '课题探索地图标识（effortSlug）不合法')
    if (!storeState.mapChiefs[slug]) {
      storeState.mapChiefs[slug] = defaultChiefRecord({ scope: 'map', workspaceId, effortSlug: slug, title })
    } else if (typeof title === 'string' && title.trim()) {
      storeState.mapChiefs[slug].title = title.trim()
    }
    return storeState.mapChiefs[slug]
  }
  if (!storeState.workspaceChief) {
    storeState.workspaceChief = defaultChiefRecord({ scope: 'workspace', workspaceId, title })
  }
  return storeState.workspaceChief
}

/**
 * Read `.phytory/wiki/index.md` and current wiki page health (shared API for #48 & #50).
 */
export async function readWorkspaceWikiIndex(workspacePath) {
  if (!isPhytoryInitialized(workspacePath)) {
    await initPhytoryWorkspace(workspacePath)
  }
  const { workspaceReal, targetPath } = await assertSafeWorkspacePath(workspacePath, WIKI_INDEX_PARTS)
  const content = existsSync(targetPath) ? await readFile(targetPath, 'utf8') : ''
  const truth = await scanPhytoryTruth(workspaceReal)
  const readAt = new Date().toISOString()
  return {
    indexPath: '.phytory/wiki/index.md',
    content,
    pages: truth.wikiPages,
    wikiPageCount: truth.wikiPages.length,
    staleWikiCount: truth.wikiPages.filter(p => p.derivedStale).length,
    readAt,
  }
}

async function computeKeyFileAnchors(workspaceReal, relPaths = []) {
  const out = []
  for (const rawPath of relPaths) {
    if (typeof rawPath !== 'string' || !rawPath.trim()) continue
    const parts = rawPath.replaceAll('\\', '/').split('/').filter(Boolean)
    if (parts.length === 0 || parts.some(p => p === '.' || p === '..')) continue
    try {
      const { targetPath } = await assertSafeWorkspacePath(workspaceReal, parts)
      if (!existsSync(targetPath)) continue
      const buf = await readFile(targetPath)
      out.push({
        path: parts.join('/'),
        sha256: createHash('sha256').update(buf).digest('hex'),
      })
    } catch {
      // skip unreadable anchor path
    }
  }
  return out
}

/**
 * Atomically append a dated, version-anchored digest into `.phytory/wiki/<topicSlug>.md`
 * and keep `.phytory/wiki/index.md` updated (shared API for #48 & #50).
 */
export async function writeWorkspaceWikiDigest(workspacePath, input = {}) {
  if (!isPhytoryInitialized(workspacePath)) {
    await initPhytoryWorkspace(workspacePath)
  }
  const { workspaceReal } = await assertSafeWorkspacePath(workspacePath)
  const topicSlug = typeof input.topicSlug === 'string' && SLUG_RE.test(input.topicSlug.trim())
    ? input.topicSlug.trim()
    : slugifyWorkItemTitle(input.topicTitle || input.summary || 'consensus', 'consensus')
  const topicTitle = redactSensitiveText(input.topicTitle || topicSlug).text
  const summary = redactSensitiveText(input.summary || '阶段共识沉淀').text
  const bullets = Array.isArray(input.bullets)
    ? input.bullets.map(b => redactSensitiveText(String(b ?? '')).text).filter(Boolean)
    : []
  const workItemIds = Array.isArray(input.workItemIds)
    ? [...new Set(input.workItemIds.filter(id => typeof id === 'string' && id.trim()))]
    : []

  const gitInfo = await getWorkspaceGitInfo(workspaceReal)
  const fileAnchors = await computeKeyFileAnchors(workspaceReal, Array.isArray(input.anchorFiles) ? input.anchorFiles : [])

  const pageParts = ['.phytory', 'wiki', `${topicSlug}.md`]
  const pageRelPath = pageParts.join('/')

  return withSerialLock(`wiki:${workspaceReal}`, async () => {
    const { targetPath: pagePath } = await assertSafeWorkspacePath(workspaceReal, pageParts)
    let existingBody = ''
    let existingFm = {}
    if (existsSync(pagePath)) {
      const raw = await readFile(pagePath, 'utf8')
      const parsed = parseMarkdownFrontmatter(raw)
      if (parsed.ok) {
        existingFm = parsed.frontmatter
        existingBody = parsed.body.trim()
      } else {
        existingBody = raw.trim()
      }
    }

    const nowIso = new Date().toISOString()
    const dateStr = nowIso.slice(0, 10)
    const entryBlock = buildWikiDigestEntry({
      date: dateStr,
      summary,
      bullets,
      workItemIds,
      gitCommit: gitInfo.isGitRepo ? gitInfo.gitHead : null,
      fileAnchors,
      supersededBy: typeof input.supersededBy === 'string' ? input.supersededBy : null,
    })

    const nextAnchors = {
      ...(gitInfo.isGitRepo && gitInfo.gitHead ? { git_commit: gitInfo.gitHead } : {}),
      work_item_ids: workItemIds,
      ...(fileAnchors.length > 0 ? { files: fileAnchors } : {}),
    }

    const nextFm = {
      ...existingFm,
      title: topicTitle,
      status: 'current',
      updated_at: nowIso,
      anchors: nextAnchors,
    }

    // Reverse-chronological: prepend the newest dated entry right below the page title.
    const nextBody = existingBody
      ? `${entryBlock}\n${existingBody}\n`
      : `# ${topicTitle}\n\n${entryBlock}`
    const serializedPage = serializeMarkdownFrontmatter(nextFm, nextBody)
    await atomicWriteText(workspaceReal, pageParts, serializedPage)

    // Update `.phytory/wiki/index.md` pointer list atomically
    const { targetPath: indexPath } = await assertSafeWorkspacePath(workspaceReal, WIKI_INDEX_PARTS)
    const rawIndex = existsSync(indexPath) ? await readFile(indexPath, 'utf8') : ''
    const parsedIndex = parseMarkdownFrontmatter(rawIndex)
    const indexFm = parsedIndex.ok ? { ...parsedIndex.frontmatter, updated_at: nowIso } : {
      title: '工作区百科索引',
      status: 'current',
      updated_at: nowIso,
      anchors: { work_item_ids: [] },
    }
    const indexBody = parsedIndex.ok ? parsedIndex.body : rawIndex
    const linkToken = `\`${topicSlug}.md\``
    const linkLine = `- [${topicTitle}](${topicSlug}.md)（${linkToken}，更新于 ${dateStr}）：${summary}`
    const lines = indexBody.split(/\r?\n/)
    const existingIdx = lines.findIndex(line => line.includes(`${topicSlug}.md`))
    if (existingIdx >= 0) {
      lines[existingIdx] = linkLine
    } else {
      if (lines.length > 0 && lines[lines.length - 1].trim() !== '') lines.push('')
      lines.push(linkLine)
    }
    const serializedIndex = serializeMarkdownFrontmatter(indexFm, `${lines.join('\n').trim()}\n`)
    await atomicWriteText(workspaceReal, WIKI_INDEX_PARTS, serializedIndex)

    return {
      topicSlug,
      relativePath: pageRelPath,
      indexPath: '.phytory/wiki/index.md',
      anchors: nextAnchors,
      updatedAt: nowIso,
    }
  })
}

/**
 * Deterministic read-only Wiki Lint inspection returning a compact Decision Brief (`decision-brief/1`).
 * Shared by Chief of Staff (#48) and Periodic Loops (#50).
 */
export async function runWorkspaceWikiLint(workspacePath, { source = 'chief-of-staff', sourceId = null, wikiIndexReadAt = null } = {}) {
  const truth = await scanPhytoryTruth(workspacePath)
  const stalePages = truth.wikiPages.filter(p => p.derivedStale)
  const parseErrors = truth.parseErrors
  const findings = []
  const decisionsNeeded = []
  const pointers = [{ label: '工作区百科索引', ref: '.phytory/wiki/index.md', kind: 'wiki' }]

  for (const page of stalePages) {
    findings.push(`${page.relativePath} 锚点漂移：${page.staleReasons.join('；')}`)
    pointers.push({ label: page.title, ref: page.relativePath, kind: 'wiki' })
    decisionsNeeded.push({
      id: `lint-${page.slug}`,
      prompt: `是否复核并刷新 ${page.relativePath} 的版本锚点？`,
      recommended: '核对最新事实后追加新日期段落',
      targetSkill: null,
      actionKind: 'wiki-refresh',
    })
  }
  for (const err of parseErrors) {
    findings.push(`${err.relativePath} YAML 异常（第 ${err.line} 行）：${err.message}`)
    pointers.push({ label: err.fileName, ref: err.relativePath, kind: 'work-item' })
  }

  const headline = stalePages.length === 0 && parseErrors.length === 0
    ? `已巡检 ${truth.wikiPages.length} 份工作区百科页，未发现锚点漂移或解析异常。`
    : `已巡检 ${truth.wikiPages.length} 份百科页：发现 ${stalePages.length} 份锚点漂移、${parseErrors.length} 处工作项解析异常。`

  return createDecisionBrief({
    source,
    sourceId,
    title: '工作区百科 Lint 巡检简报',
    status: stalePages.length > 0 || parseErrors.length > 0 ? 'needs_decision' : 'info',
    headline,
    findings: findings.length > 0 ? findings : ['全部百科页面锚点与当前工作区一致。'],
    decisionsNeeded,
    pointers,
    wikiIndexReadAt: wikiIndexReadAt ?? new Date().toISOString(),
  })
}

/**
 * Append a Decision Brief (`decision-brief/1`) to the workspace Chief of Staff feed (used by #48 & #50).
 */
export async function appendChiefDecisionBrief(workspacePath, workspaceId, briefInput) {
  const brief = createDecisionBrief(briefInput)
  return withSerialLock(`chief:${workspacePath}`, async () => {
    const { workspaceReal, state } = await readChiefStore(workspacePath, workspaceId)
    const chief = getOrCreateTargetChief(state, { workspaceId, scope: 'workspace' })
    chief.briefs = [brief, ...chief.briefs].slice(0, MAX_BRIEFS)
    chief.updatedAt = new Date().toISOString()
    await saveChiefStore(workspaceReal, state)
    return brief
  })
}

function syncChiefWikiCounts(chief, wikiInfo) {
  chief.wikiPageCount = wikiInfo.wikiPageCount
  chief.staleWikiCount = wikiInfo.staleWikiCount
}

export function createPhytoryChiefHandler(ctx, config = {}) {
  const prefix = phytoryChiefBasePath(config.mountPrefix)
  const trusted = trustedHostSet(config.trustedHosts)
  const subagentCoordinator = config.subagentCoordinator ?? null

  const handler = async function handlePhytoryChief(req, res) {
    try {
      const url = new URL(req.url ?? '', 'http://localhost')
      const subpath = url.pathname.startsWith(prefix) ? (url.pathname.slice(prefix.length) || '/') : url.pathname
      fence(req, trusted, { requireOriginForNonGet: true })

      // GET /state?workspaceId=...
      if (req.method === 'GET' && subpath === '/state') {
        const workspaceId = validateWorkspaceId(url.searchParams.get('workspaceId'))
        const workspace = resolveWorkspace(ctx, workspaceId)
        const wikiInfo = await readWorkspaceWikiIndex(workspace.path)
        const { state } = await readChiefStore(workspace.path, workspaceId)
        const workspaceChief = state.workspaceChief
          ? { ...state.workspaceChief, wikiPageCount: wikiInfo.wikiPageCount, staleWikiCount: wikiInfo.staleWikiCount }
          : null
        const mapChiefs = Object.values(state.mapChiefs ?? {}).map(c => ({
          ...c,
          wikiPageCount: wikiInfo.wikiPageCount,
          staleWikiCount: wikiInfo.staleWikiCount,
        }))
        return send(res, 200, {
          workspaceId,
          wikiIndexPath: wikiInfo.indexPath,
          wikiPages: wikiInfo.pages,
          workspaceChief,
          mapChiefs,
        })
      }

      // POST /ensure (pinned workspace singleton OR explicit per-map topic chief sharing .phytory/wiki/)
      if (req.method === 'POST' && subpath === '/ensure') {
        const body = await readJsonBody(req)
        const workspaceId = validateWorkspaceId(body.workspaceId)
        const workspace = resolveWorkspace(ctx, workspaceId)
        const scope = body.scope === 'map' ? 'map' : 'workspace'
        const effortSlug = scope === 'map' ? body.effortSlug : null
        const wikiInfo = await readWorkspaceWikiIndex(workspace.path)

        const result = await withSerialLock(`chief:${workspace.path}`, async () => {
          const { workspaceReal, state } = await readChiefStore(workspace.path, workspaceId)
          const chief = getOrCreateTargetChief(state, {
            workspaceId,
            scope,
            effortSlug,
            title: body.title,
          })
          syncChiefWikiCounts(chief, wikiInfo)
          chief.updatedAt = new Date().toISOString()
          await saveChiefStore(workspaceReal, state)
          return chief
        })
        return send(res, 200, { chief: result, wikiPages: wikiInfo.pages })
      }

      // POST /wiki/read-index (explicitly reads .phytory/wiki/index.md and stamps chief.wikiIndexReadAt)
      if (req.method === 'POST' && subpath === '/wiki/read-index') {
        const body = await readJsonBody(req)
        const workspaceId = validateWorkspaceId(body.workspaceId)
        const workspace = resolveWorkspace(ctx, workspaceId)
        const scope = body.scope === 'map' ? 'map' : 'workspace'
        const effortSlug = scope === 'map' ? body.effortSlug : null
        const wikiInfo = await readWorkspaceWikiIndex(workspace.path)

        const chief = await withSerialLock(`chief:${workspace.path}`, async () => {
          const { workspaceReal, state } = await readChiefStore(workspace.path, workspaceId)
          const target = getOrCreateTargetChief(state, { workspaceId, scope, effortSlug })
          target.wikiIndexReadAt = wikiInfo.readAt
          syncChiefWikiCounts(target, wikiInfo)
          target.updatedAt = new Date().toISOString()
          await saveChiefStore(workspaceReal, state)
          return target
        })
        return send(res, 200, { ...wikiInfo, chief })
      }

      // POST /wiki/digest (append dated anchored consensus to .phytory/wiki/<topic>.md)
      if (req.method === 'POST' && subpath === '/wiki/digest') {
        const body = await readJsonBody(req)
        const workspaceId = validateWorkspaceId(body.workspaceId)
        const workspace = resolveWorkspace(ctx, workspaceId)
        const digest = await writeWorkspaceWikiDigest(workspace.path, body)
        const wikiInfo = await readWorkspaceWikiIndex(workspace.path)
        return send(res, 200, { digest, wikiPages: wikiInfo.pages })
      }

      // POST /delegate (enforces wiki/index.md read, read-only AFK allowlist, and human approval gate)
      if (req.method === 'POST' && subpath === '/delegate') {
        const body = await readJsonBody(req)
        const workspaceId = validateWorkspaceId(body.workspaceId)
        const workspace = resolveWorkspace(ctx, workspaceId)
        const scope = body.scope === 'map' ? 'map' : 'workspace'
        const effortSlug = scope === 'map' ? body.effortSlug : null

        const { state: preState } = await readChiefStore(workspace.path, workspaceId)
        const existingChief = scope === 'map' && effortSlug
          ? preState.mapChiefs?.[effortSlug]
          : preState.workspaceChief

        if (body.requireExplicitWikiRead === true && !existingChief?.wikiIndexReadAt) {
          const err = new HostRouteError(412, '主控台在决策与委派前必须先读取 .phytory/wiki/index.md')
          err.code = 'WIKI_INDEX_NOT_READ'
          throw err
        }

        // Always read `.phytory/wiki/index.md` fresh before deciding/delegating
        const wikiInfo = await readWorkspaceWikiIndex(workspace.path)
        const policy = evaluateChiefActionPolicy({
          kind: body.kind,
          targetSkill: body.targetSkill,
          readOnly: body.readOnly,
          mutatesFiles: body.mutatesFiles,
          recurring: body.recurring,
          batch: body.batch,
        })

        // Gate ALL non-autonomous actions behind an explicit human approval proposal card!
        if (!policy.allowedAutonomous) {
          const proposal = {
            id: `prop-${randomUUID().slice(0, 10)}`,
            kind: typeof body.kind === 'string' && body.kind.trim() ? body.kind.trim() : 'workflow-advance',
            title: typeof body.title === 'string' && body.title.trim()
              ? body.title.trim()
              : (body.targetSkill ? `推进 /${String(body.targetSkill).replace(/^\/+/, '')}` : '待你批准的操作建议'),
            rationale: typeof body.prompt === 'string' && body.prompt.trim()
              ? redactSensitiveText(body.prompt.trim()).text
              : policy.blockedReason,
            blockedReason: policy.blockedReason,
            targetSkill: policy.routeSuggestion?.targetSkill ?? (typeof body.targetSkill === 'string' ? body.targetSkill.replace(/^\/+/, '') : null),
            routeSuggestion: policy.routeSuggestion,
            payload: body.payload && typeof body.payload === 'object' ? body.payload : undefined,
            status: 'pending',
            createdAt: new Date().toISOString(),
            decidedAt: null,
          }

          const brief = createDecisionBrief({
            source: 'chief-of-staff',
            sourceId: existingChief?.nodeId ?? workspaceChiefNodeId(workspaceId),
            title: `待批准建议：${proposal.title}`,
            status: 'needs_decision',
            headline: policy.blockedReason,
            findings: [proposal.rationale],
            decisionsNeeded: [
              {
                id: proposal.id,
                prompt: `是否批准「${proposal.title}」？`,
                recommended: proposal.routeSuggestion
                  ? `确认后转入 /${proposal.routeSuggestion.targetSkill}`
                  : '由你点击批准后再执行',
                targetSkill: proposal.targetSkill,
                actionKind: proposal.kind,
              },
            ],
            pointers: [{ label: '工作区百科索引', ref: '.phytory/wiki/index.md', kind: 'wiki' }],
            wikiIndexReadAt: wikiInfo.readAt,
          })

          const updatedChief = await withSerialLock(`chief:${workspace.path}`, async () => {
            const { workspaceReal, state } = await readChiefStore(workspace.path, workspaceId)
            const chief = getOrCreateTargetChief(state, { workspaceId, scope, effortSlug })
            chief.wikiIndexReadAt = wikiInfo.readAt
            syncChiefWikiCounts(chief, wikiInfo)
            chief.proposals = [proposal, ...chief.proposals].slice(0, MAX_PROPOSALS)
            chief.briefs = [brief, ...chief.briefs].slice(0, MAX_BRIEFS)
            chief.updatedAt = new Date().toISOString()
            await saveChiefStore(workspaceReal, state)
            return chief
          })

          return send(res, 202, {
            status: 'proposal_required',
            code: policy.code,
            proposal,
            brief,
            chief: updatedChief,
          })
        }

        // Autonomous read-only AFK delegation (`fact-research`, `wiki-lint`, `retro-readonly`)
        const kind = body.kind
        let subagentJob = null
        let subagentFailed = false
        if (subagentCoordinator && typeof subagentCoordinator.enqueue === 'function') {
          try {
            subagentJob = subagentCoordinator.enqueue({
              lane: 'foreground',
              prompt: `[Chief Read-Only AFK · ${kind}] 先读 .phytory/wiki/index.md：${String(body.prompt ?? kind)}`,
              ...(typeof body.targetSkill === 'string' && body.targetSkill.trim() ? { skill: body.targetSkill.trim() } : {}),
              callerSkill: 'chief-of-staff',
              cwd: workspace.path,
              workspaceId,
              metadata: { chiefReadOnly: true, taskKind: kind, wikiIndexPath: '.phytory/wiki/index.md' },
            })
          } catch {
            subagentFailed = true
          }
        }

        const nodeId = scope === 'map' && effortSlug
          ? mapChiefNodeId(workspaceId, effortSlug)
          : workspaceChiefNodeId(workspaceId)

        let brief
        if (kind === 'wiki-lint') {
          brief = await runWorkspaceWikiLint(workspace.path, {
            source: 'chief-of-staff',
            sourceId: nodeId,
            wikiIndexReadAt: wikiInfo.readAt,
          })
        } else if (kind === 'retro-readonly') {
          brief = createDecisionBrief({
            source: 'chief-of-staff',
            sourceId: nodeId,
            title: '只读复盘草案简报（/retro 草案）',
            status: 'needs_decision',
            headline: '已在只读沙箱起草复盘改进项（Retro Proposal），未改动任何工作区文件。',
            findings: [
              `已对照 .phytory/wiki/index.md（共 ${wikiInfo.wikiPageCount} 份百科页）回溯近期摩擦点。`,
              '全部改进项仅以草案呈现，需你逐条勾选批准后才能回写工作区规范。',
            ],
            decisionsNeeded: [
              {
                id: `retro-${randomUUID().slice(0, 6)}`,
                prompt: '是否打开 /retro 逐条审核并勾选回写这些复盘改进项？',
                recommended: '人工确认后按需回写',
                targetSkill: 'retro',
                actionKind: 'retro-writeback',
              },
            ],
            pointers: [{ label: '工作区百科索引', ref: '.phytory/wiki/index.md', kind: 'wiki' }],
            wikiIndexReadAt: wikiInfo.readAt,
          })
        } else {
          const cleanPrompt = redactSensitiveText(String(body.prompt ?? '事实调研')).text
          brief = createDecisionBrief({
            source: 'chief-of-staff',
            sourceId: nodeId,
            title: '只读事实调研简报',
            status: 'info',
            headline: `已向干净窗口只读子代理委派调研任务${subagentJob ? `（${subagentJob.id}）` : ''}，结果将以简报回收。`,
            findings: [
              `调研焦点：${cleanPrompt}`,
              `已附带稀疏指针：.phytory/wiki/index.md（读取于 ${wikiInfo.readAt}）`,
            ],
            decisionsNeeded: [],
            pointers: [{ label: '工作区百科索引', ref: '.phytory/wiki/index.md', kind: 'wiki' }],
            wikiIndexReadAt: wikiInfo.readAt,
          })
        }

        const updated = await withSerialLock(`chief:${workspace.path}`, async () => {
          const { workspaceReal, state } = await readChiefStore(workspace.path, workspaceId)
          const chief = getOrCreateTargetChief(state, { workspaceId, scope, effortSlug })
          chief.wikiIndexReadAt = wikiInfo.readAt
          syncChiefWikiCounts(chief, wikiInfo)
          chief.completedSubagentCount = (chief.completedSubagentCount ?? 0) + 1
          const retroSuggested = kind !== 'retro-readonly' && shouldAutoTriggerReadonlyRetro({
            sessionFailed: subagentFailed || body.sessionFailed === true,
            completedSubagentCount: chief.completedSubagentCount,
          })
          chief.briefs = [brief, ...chief.briefs].slice(0, MAX_BRIEFS)
          chief.updatedAt = new Date().toISOString()
          await saveChiefStore(workspaceReal, state)
          return { chief, retroSuggested }
        })

        return send(res, 200, {
          status: 'delegated',
          subagentJob,
          brief,
          retroSuggested: updated.retroSuggested,
          chief: updated.chief,
        })
      }

      // POST /proposals/:proposalId/decide (explicit human click gate)
      const propMatch = /^\/proposals\/([^/]+)\/decide$/.exec(subpath)
      if (req.method === 'POST' && propMatch) {
        const proposalId = decodeURIComponent(propMatch[1])
        const body = await readJsonBody(req)
        const workspaceId = validateWorkspaceId(body.workspaceId)
        const workspace = resolveWorkspace(ctx, workspaceId)
        const scope = body.scope === 'map' ? 'map' : 'workspace'
        const effortSlug = scope === 'map' ? body.effortSlug : null
        const decision = body.decision === 'approve' ? 'approved' : body.decision === 'reject' ? 'rejected' : null
        if (!decision) fail(400, 'decision 必须是 approve 或 reject')
        if (body.humanConfirmed !== true) {
          const err = new HostRouteError(403, '主控台建议卡必须由人类明确点击确认（humanConfirmed: true）')
          err.code = 'HUMAN_APPROVAL_REQUIRED'
          throw err
        }

        const outcome = await withSerialLock(`chief:${workspace.path}`, async () => {
          const { workspaceReal, state } = await readChiefStore(workspace.path, workspaceId)
          const chief = getOrCreateTargetChief(state, { workspaceId, scope, effortSlug })
          const proposal = chief.proposals.find(p => p.id === proposalId)
          if (!proposal) fail(404, `未找到待审建议卡：${proposalId}`)
          proposal.status = decision
          proposal.decidedAt = new Date().toISOString()

          const brief = createDecisionBrief({
            source: 'chief-of-staff',
            sourceId: chief.nodeId,
            title: decision === 'approved' ? `已批准：${proposal.title}` : `已驳回：${proposal.title}`,
            status: 'info',
            headline: decision === 'approved'
              ? (proposal.targetSkill
                  ? `你已批准「${proposal.title}」，请在干净窗口启动 /${proposal.targetSkill} 继续推进。`
                  : `你已批准「${proposal.title}」，按授权继续处理。`)
              : `你已驳回「${proposal.title}」，工作区文件保持不变。`,
            findings: [proposal.rationale],
            decisionsNeeded: [],
            pointers: [{ label: '工作区百科索引', ref: '.phytory/wiki/index.md', kind: 'wiki' }],
            wikiIndexReadAt: chief.wikiIndexReadAt,
          })
          chief.briefs = [brief, ...chief.briefs].slice(0, MAX_BRIEFS)
          chief.updatedAt = new Date().toISOString()
          await saveChiefStore(workspaceReal, state)
          return { proposal, brief, chief }
        })

        return send(res, 200, outcome)
      }

      // POST /rollover (Smart Zone >= 150k: Wiki digest + redacted /handoff + in-place Fresh Chief swap)
      if (req.method === 'POST' && subpath === '/rollover') {
        const body = await readJsonBody(req)
        const workspaceId = validateWorkspaceId(body.workspaceId)
        const workspace = resolveWorkspace(ctx, workspaceId)
        const scope = body.scope === 'map' ? 'map' : 'workspace'
        const effortSlug = scope === 'map' ? body.effortSlug : null

        const tokensAtRollover = typeof body.tokensAtRollover === 'number' && Number.isFinite(body.tokensAtRollover)
          ? Math.max(0, Math.round(body.tokensAtRollover))
          : 0

        // Step 1: Write durable dated + anchored consensus into `.phytory/wiki/`
        const wikiDigest = await writeWorkspaceWikiDigest(workspace.path, {
          topicSlug: body.topicSlug || (effortSlug ? `effort-${effortSlug}` : 'chief-consensus'),
          topicTitle: body.topicTitle || (effortSlug ? `课题共识 · ${effortSlug}` : '工作区主控共识'),
          summary: body.summary || '超区滚动接续：沉淀本阶段耐久共识',
          bullets: Array.isArray(body.bullets) && body.bullets.length > 0
            ? body.bullets
            : ['旧会话已归档为历史指针，新窗口从工作区百科索引接续。'],
          workItemIds: Array.isArray(body.workItemIds) ? body.workItemIds : [],
          anchorFiles: Array.isArray(body.anchorFiles) ? body.anchorFiles : [],
        })

        // Step 2: Create redacted pointer-only Handoff Packet in `.phytory/runtime/handoffs/`
        const handoff = await createRuntimeHandoffPacket({
          workspacePath: workspace.path,
          workspaceId,
          input: {
            title: body.handoffTitle || `主控台滚动接续：${wikiDigest.topicSlug}`,
            sourceNodeId: scope === 'map' && effortSlug ? mapChiefNodeId(workspaceId, effortSlug) : workspaceChiefNodeId(workspaceId),
            sourceSessionId: typeof body.currentSessionId === 'string' ? body.currentSessionId : null,
            summary: body.summary || '主控台已完成 Wiki 沉淀，请在干净窗口接续统筹。',
            currentState: [
              `耐久共识已写入 ${wikiDigest.relativePath}`,
              `旧会话（约 ${Math.round(tokensAtRollover / 1000)}k tokens）已归档为历史指针`,
            ],
            nextSteps: Array.isArray(body.nextSteps) && body.nextSteps.length > 0
              ? body.nextSteps
              : ['阅读 .phytory/wiki/index.md 后继续推进待拍板事项'],
            pointers: [
              { label: '工作区百科索引', ref: '.phytory/wiki/index.md', kind: 'wiki' },
              { label: '本次沉淀共识页', ref: wikiDigest.relativePath, kind: 'wiki' },
            ],
            suggestedSkills: Array.isArray(body.suggestedSkills) && body.suggestedSkills.length > 0
              ? body.suggestedSkills
              : [{ skill: 'chief-of-staff', reason: '在干净窗口接续统筹全局' }],
          },
        })

        // Step 3: Launch a clean Fresh top-level Chief session (never lossy /compact)
        const launched = await launchFreshHandoffSession(ctx, {
          workspacePath: workspace.path,
          workspaceId,
          relativePath: handoff.relativePath,
          sourceNodeId: handoff.packet.sourceNodeId,
        })

        const wikiInfo = await readWorkspaceWikiIndex(workspace.path)
        const archivedSessionPointer = {
          sessionId: typeof body.currentSessionId === 'string' && body.currentSessionId.trim()
            ? body.currentSessionId.trim()
            : `archived-${randomUUID().slice(0, 8)}`,
          archivedAt: new Date().toISOString(),
          tokensAtRollover,
          handoffPath: handoff.relativePath,
          wikiAnchorPath: wikiDigest.relativePath,
          summary: redactSensitiveText(body.summary || '阶段滚动接续').text,
        }

        const updated = await withSerialLock(`chief:${workspace.path}`, async () => {
          const { workspaceReal, state } = await readChiefStore(workspace.path, workspaceId)
          const chief = getOrCreateTargetChief(state, { workspaceId, scope, effortSlug })
          chief.sessionHistory = [archivedSessionPointer, ...chief.sessionHistory].slice(0, MAX_SESSION_HISTORY)
          chief.sessionId = launched.sessionId
          chief.tokenCount = 0
          chief.wikiIndexReadAt = wikiInfo.readAt
          syncChiefWikiCounts(chief, wikiInfo)

          const brief = createDecisionBrief({
            source: 'chief-of-staff',
            sourceId: chief.nodeId,
            title: '已完成 Wiki 沉淀与 /handoff 滚动接续',
            status: 'info',
            headline: `已沉淀共识至 ${wikiDigest.relativePath} 并切入干净的 Fresh 主控会话（${launched.sessionId}），旧会话保留为历史指针。`,
            findings: [
              `交接信封已脱敏并暂存至 ${handoff.relativePath}`,
              `上下文计数器已清零（原占用约 ${Math.round(tokensAtRollover / 1000)}k tokens），未使用有损 /compact。`,
            ],
            decisionsNeeded: [],
            pointers: [
              { label: '本次百科沉淀', ref: wikiDigest.relativePath, kind: 'wiki' },
              { label: '便携交接包', ref: handoff.relativePath, kind: 'artifact' },
            ],
            wikiIndexReadAt: wikiInfo.readAt,
          })
          chief.briefs = [brief, ...chief.briefs].slice(0, MAX_BRIEFS)
          chief.updatedAt = new Date().toISOString()
          await saveChiefStore(workspaceReal, state)
          return { chief, brief }
        })

        return send(res, 200, {
          chief: updated.chief,
          brief: updated.brief,
          wikiDigest,
          handoff,
          freshSessionId: launched.sessionId,
          archivedSessionPointer,
        })
      }

      fail(404, '未找到对应的长程主控台接口')
    } catch (error) {
      if (error instanceof HostRouteError) {
        return send(
          res,
          error.status,
          { error: error.message, ...(error.code ? { code: error.code } : {}) },
          error.headers,
        )
      }
      return send(res, 500, { error: error instanceof Error ? error.message : '长程主控台服务处理失败' })
    }
  }

  return { handler }
}

export function registerPhytoryChief(ctx, config = {}) {
  const webServer = safeService(ctx, 'webServer')
  if (!webServer || typeof webServer.register !== 'function') {
    return () => {}
  }
  const prefix = phytoryChiefBasePath(config.mountPrefix)
  const { handler } = createPhytoryChiefHandler(ctx, config)
  const mount = () => {
    const unregister = webServer.register({ kind: 'prefix', path: prefix, handler })
    return () => {
      if (typeof unregister === 'function') unregister()
    }
  }
  if (typeof ctx?.effect === 'function') {
    return ctx.effect(mount, 'phytory chief-of-staff coordinator routes')
  }
  return mount()
}
