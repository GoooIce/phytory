/**
 * Host engine, HTTP routes, and `dsh` tool for `/retro` Fresh read-only retrospectives,
 * severity-sorted checkable diff proposal cards, selective atomic writeback, and
 * `.phytory/checks/` Brake 1 deterministic guardrail persistence
 * (Spec #33, Ticket #44, ADR-0002 / ADR-0004).
 *
 * Mounts `/thoughtdag/api/phytory-retro/*`:
 *   - GET  /list?workspaceId=...
 *   - POST /run
 *   - GET  /:slug?workspaceId=...
 *   - POST /:slug/apply
 *   - POST /verify-brake1
 *
 * Hard boundaries:
 *   - Default Fresh read-only analysis over redacted logs; writes ONLY the retro artifact under
 *     `.phytory/artifacts/retros/<date>-<slug>.md` and never touches workspace rules/checks until
 *     the user explicitly checks & approves individual proposals.
 *   - Never silently edits `.git/hooks/` or user global config; in Git repos, local `.git/hooks/pre-commit`
 *     or CI config updates require explicit secondary confirmation (`secondaryConfirmedIds`).
 *   - Strictly isolated from append-only human & hypothesis ledgers (ADR-0002).
 */
import { existsSync } from 'node:fs'
import { chmod, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  PHYTORY_RETRO_API_BASE,
  analyzeRetroSources,
  assertRetroTargetPathAllowed,
  buildRetroArtifactMarkdown,
  parseRetroArtifactMarkdown,
  phytoryRetroBasePath,
} from '../../packages/workbench-protocols/src/phytory-retro-contract.mjs'
import {
  HostRouteError,
  failHostRoute as fail,
  fence,
  safeService,
  sendJson as send,
  trustedHostSet,
} from './host-utils.mjs'
import { discoverWorkspaceChecks, runBrake1Guardrails } from './phytory-brake1.mjs'
import { writeWorkspaceWikiDigest } from './phytory-chief.mjs'
import { applyDomainDocProposal } from './phytory-domain-docs.mjs'
import {
  assertSafeWorkspacePath,
  atomicWriteText,
  getWorkspaceGitInfo,
  initPhytoryWorkspace,
  isPhytoryInitialized,
  withSerialLock,
} from './phytory-store.mjs'
import { getSharedWorkflowHooksRegistry } from './workflow-hooks.mjs'

const MAX_JSON_BODY = 2 * 1024 * 1024
const RETRO_SLUG_RE = /^[a-z0-9][a-z0-9-]{1,96}$/i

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

function validateRetroSlug(raw) {
  const slug = typeof raw === 'string' ? raw.trim() : ''
  if (!RETRO_SLUG_RE.test(slug)) {
    fail(400, `无效的复盘标识：${slug}`)
  }
  return slug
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

async function readOptionalFile(workspaceReal, relPath) {
  const parts = relPath.split('/').filter(Boolean)
  try {
    const { targetPath } = await assertSafeWorkspacePath(workspaceReal, parts)
    if (!existsSync(targetPath)) return ''
    return await readFile(targetPath, 'utf8')
  } catch {
    return ''
  }
}

async function collectWorkspaceRuleSnapshot(workspaceReal) {
  const candidates = ['AGENTS.md', 'CODING_STANDARDS.md', 'GLOSSARY.md', 'Makefile', 'package.json']
  const files = {}
  for (const rel of candidates) {
    const text = await readOptionalFile(workspaceReal, rel)
    if (text) files[rel] = text
  }
  return files
}

async function collectHostSessionLogsForRedaction(ctx, explicitLogs = []) {
  const out = []
  if (Array.isArray(explicitLogs)) {
    for (const entry of explicitLogs) {
      if (typeof entry === 'string' && entry.trim()) out.push(entry)
    }
  }
  // Optionally pull read-only summaries from active host session projections if present
  const sessions = safeService(ctx, 'sessions')
  if (sessions && typeof sessions.list === 'function') {
    try {
      const listed = sessions.list()
      if (Array.isArray(listed)) {
        for (const s of listed.slice(0, 12)) {
          const summary = [s?.title, s?.lastError, s?.summary].filter(Boolean).join(' | ')
          if (summary) out.push(summary)
        }
      }
    } catch {
      // Read-only best-effort session log scan
    }
  }
  return out
}

/**
 * List persisted `.phytory/artifacts/retros/*.md` reports and discovered `.phytory/checks/`.
 */
export async function listRetroReports(workspaceRoot) {
  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot)
  const retrosDir = join(workspaceReal, '.phytory', 'artifacts', 'retros')
  const reports = []
  if (existsSync(retrosDir)) {
    const entries = await readdir(retrosDir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (!entry.isFile() || entry.isSymbolicLink() || !entry.name.endsWith('.md')) continue
      const full = join(retrosDir, entry.name)
      const raw = await readFile(full, 'utf8').catch(() => '')
      const rel = `.phytory/artifacts/retros/${entry.name}`
      const parsed = parseRetroArtifactMarkdown(raw, rel)
      if (parsed.ok) reports.push(parsed.report)
    }
  }
  reports.sort((a, b) => (a.createdAt > b.createdAt ? -1 : a.createdAt < b.createdAt ? 1 : 0))
  const checks = await discoverWorkspaceChecks(workspaceReal)
  const gitInfo = await getWorkspaceGitInfo(workspaceReal)
  return {
    reports,
    checks,
    isGitRepo: Boolean(gitInfo?.isGitRepo),
    workflowHooks: getSharedWorkflowHooksRegistry().summary(),
  }
}

/**
 * Read a single persisted retro report by slug.
 */
export async function readRetroReport(workspaceRoot, slug) {
  const cleanSlug = validateRetroSlug(slug)
  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot)
  const relParts = ['.phytory', 'artifacts', 'retros', `${cleanSlug}.md`]
  const { targetPath } = await assertSafeWorkspacePath(workspaceReal, relParts)
  if (!existsSync(targetPath)) {
    fail(404, `未找到复盘提案记录：${cleanSlug}`)
  }
  const raw = await readFile(targetPath, 'utf8')
  const parsed = parseRetroArtifactMarkdown(raw, relParts.join('/'))
  if (!parsed.ok) {
    fail(400, parsed.error)
  }
  return parsed.report
}

/**
 * Run a Fresh read-only retrospective over redacted session logs & workspace rules,
 * persisting ONLY the artifact `.phytory/artifacts/retros/<date>-<slug>.md` with zero
 * target file writes.
 */
export async function runFreshReadOnlyRetro(workspaceRoot, input = {}, ctx = null) {
  if (!isPhytoryInitialized(workspaceRoot)) {
    await initPhytoryWorkspace(workspaceRoot)
  }
  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot)
  const [gitInfo, workspaceFiles, existingChecks] = await Promise.all([
    getWorkspaceGitInfo(workspaceReal),
    collectWorkspaceRuleSnapshot(workspaceReal),
    discoverWorkspaceChecks(workspaceReal),
  ])

  const logs = await collectHostSessionLogsForRedaction(
    ctx,
    Array.isArray(input.sessionLogs) ? input.sessionLogs : [],
  )

  const report = analyzeRetroSources({
    slug: typeof input.slug === 'string' ? input.slug : '',
    title: typeof input.title === 'string' && input.title.trim() ? input.title.trim() : '阶段复盘与确定性门禁提案',
    workspacePath: workspaceReal,
    alternateWorkspacePath: workspaceRoot,
    isGitRepo: Boolean(gitInfo?.isGitRepo),
    logs,
    workspaceFiles,
    existingChecks,
    customProposals: Array.isArray(input.customProposals) ? input.customProposals : [],
  })

  const relParts = ['.phytory', 'artifacts', 'retros', `${report.slug}.md`]
  const markdown = buildRetroArtifactMarkdown(report)
  await withSerialLock(`retro:${workspaceReal}:${report.slug}`, async () => {
    await atomicWriteText(workspaceReal, relParts, markdown)
  })

  return {
    retro: report,
    artifactPath: report.artifactPath,
    redaction: report.redaction,
    isGitRepo: report.isGitRepo,
  }
}

/**
 * Atomically apply ONLY user-checked proposals from a persisted retro report.
 * Unchecked items are strictly never written. `.git/hooks/` and CI configs require
 * explicit `secondaryConfirmedIds` inside a real Git repository; global config paths are
 * unconditionally rejected.
 */
export async function applyCheckedRetroProposals(workspaceRoot, slug, input = {}) {
  const cleanSlug = validateRetroSlug(slug)
  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot)
  const approvedSet = new Set(
    (Array.isArray(input.approvedIds) ? input.approvedIds : [])
      .map(id => (typeof id === 'string' ? id.trim() : ''))
      .filter(Boolean),
  )
  const secondarySet = new Set(
    (Array.isArray(input.secondaryConfirmedIds) ? input.secondaryConfirmedIds : [])
      .map(id => (typeof id === 'string' ? id.trim() : ''))
      .filter(Boolean),
  )
  const authGlossarySet = new Set(
    (Array.isArray(input.authorizeGlossaryRevisionIds) ? input.authorizeGlossaryRevisionIds : [])
      .map(id => (typeof id === 'string' ? id.trim() : ''))
      .filter(Boolean),
  )

  return withSerialLock(`retro-apply:${workspaceReal}:${cleanSlug}`, async () => {
    const report = await readRetroReport(workspaceReal, cleanSlug)
    const gitInfo = await getWorkspaceGitInfo(workspaceReal)
    const isGitRepo = Boolean(gitInfo?.isGitRepo)

    const applied = []
    const skipped = []
    const blocked = []
    const appliedIdSet = new Set(report.appliedIds ?? [])

    for (const proposal of report.proposals) {
      if (!approvedSet.has(proposal.id)) {
        skipped.push({ id: proposal.id, targetPath: proposal.targetPath, reason: 'unchecked' })
        continue
      }

      const pathCheck = assertRetroTargetPathAllowed(proposal.targetPath, proposal.targetKind, {
        isGitRepo,
        secondaryConfirmed: secondarySet.has(proposal.id),
      })
      if (!pathCheck.ok) {
        blocked.push({
          id: proposal.id,
          targetPath: proposal.targetPath,
          code: pathCheck.code,
          error: pathCheck.error,
        })
        continue
      }

      const normalizedPath = pathCheck.normalizedPath
      const parts = normalizedPath.split('/').filter(Boolean)

      if (proposal.targetKind === 'glossary' && proposal.glossaryProposal) {
        try {
          const docRes = await applyDomainDocProposal(workspaceReal, {
            ...proposal.glossaryProposal,
            target: 'glossary',
          }, {
            authorizeRevision: authGlossarySet.has(proposal.id),
          })
          appliedIdSet.add(proposal.id)
          proposal.applied = true
          applied.push({
            id: proposal.id,
            targetKind: proposal.targetKind,
            targetPath: normalizedPath,
            receipt: docRes.receipt,
          })
        } catch (error) {
          blocked.push({
            id: proposal.id,
            targetPath: normalizedPath,
            code: error instanceof HostRouteError && error.code ? error.code : 'DOMAIN_DOC_CONFLICT',
            error: error instanceof Error ? error.message : String(error),
            ...(error?.details ? { details: error.details } : {}),
          })
        }
        continue
      }

      if (proposal.targetKind === 'wiki' && proposal.wikiDigest) {
        const wikiRes = await writeWorkspaceWikiDigest(workspaceReal, {
          topicSlug: proposal.wikiDigest.topicSlug,
          topicTitle: proposal.wikiDigest.topicTitle || proposal.title,
          summary: proposal.wikiDigest.summary || proposal.rationale,
          bullets: Array.isArray(proposal.wikiDigest.bullets) ? proposal.wikiDigest.bullets : [proposal.rationale],
        })
        appliedIdSet.add(proposal.id)
        proposal.applied = true
        applied.push({
          id: proposal.id,
          targetKind: proposal.targetKind,
          targetPath: wikiRes.relativePath,
          indexPath: wikiRes.indexPath,
        })
        continue
      }

      // Atomic writeback for `check`, `agents`, `coding-standards`, `skill`, `check-entrypoint`,
      // and explicitly secondary-confirmed `git-hook` / `ci-config`
      let contentToWrite = proposal.afterContent
      if (proposal.targetKind === 'check' && proposal.checkDefinition) {
        contentToWrite = `${JSON.stringify({ ...proposal.checkDefinition, readOnly: true, enabled: true }, null, 2)}\n`
      }
      const writtenPath = await atomicWriteText(workspaceReal, parts, contentToWrite)
      if (proposal.targetKind === 'git-hook') {
        await chmod(writtenPath, 0o755).catch(() => {})
      }
      appliedIdSet.add(proposal.id)
      proposal.applied = true
      applied.push({
        id: proposal.id,
        targetKind: proposal.targetKind,
        targetPath: normalizedPath,
      })
    }

    report.appliedIds = [...appliedIdSet]
    const updatedMd = buildRetroArtifactMarkdown(report)
    await atomicWriteText(workspaceReal, ['.phytory', 'artifacts', 'retros', `${report.slug}.md`], updatedMd)

    const checksDiscovered = await discoverWorkspaceChecks(workspaceReal)
    return {
      retro: report,
      applied,
      skipped,
      blocked,
      checksDiscovered,
    }
  })
}

/**
 * Dry-run Brake 1 read-only sandbox checks (`.phytory/checks/` + domain pack `brake1Validators`)
 * so users can immediately verify newly persisted guardrails.
 */
export async function verifyWorkspaceBrake1Guardrails(workspaceRoot) {
  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot)
  return runBrake1Guardrails({
    workspaceRoot: workspaceReal,
    sliceCwd: workspaceReal,
    profile: 'code',
    codeChecks: [],
    workspaceChecksEnabled: true,
  })
}

export function createPhytoryRetroHandler(ctx, config = {}) {
  const prefix = phytoryRetroBasePath(config.mountPrefix)
  const trusted = trustedHostSet(config.trustedHosts)

  const handler = async function handlePhytoryRetro(req, res) {
    try {
      const url = new URL(req.url ?? '', 'http://localhost')
      const subpath = url.pathname.startsWith(prefix) ? (url.pathname.slice(prefix.length) || '/') : url.pathname
      fence(req, trusted, { requireOriginForNonGet: true })

      // GET /list?workspaceId=...
      if (req.method === 'GET' && (subpath === '/list' || subpath === '/' || subpath === '')) {
        const workspaceId = validateWorkspaceId(url.searchParams.get('workspaceId'))
        const workspace = resolveWorkspace(ctx, workspaceId)
        const result = await listRetroReports(workspace.path)
        return send(res, 200, { workspaceId, ...result })
      }

      // POST /run
      if (req.method === 'POST' && subpath === '/run') {
        const body = await readJsonBody(req)
        const workspaceId = validateWorkspaceId(body.workspaceId)
        const workspace = resolveWorkspace(ctx, workspaceId)
        const result = await runFreshReadOnlyRetro(workspace.path, body, ctx)
        return send(res, 201, { workspaceId, ...result })
      }

      // POST /verify-brake1
      if (req.method === 'POST' && subpath === '/verify-brake1') {
        const body = await readJsonBody(req)
        const workspaceId = validateWorkspaceId(body.workspaceId)
        const workspace = resolveWorkspace(ctx, workspaceId)
        const result = await verifyWorkspaceBrake1Guardrails(workspace.path)
        return send(res, 200, { workspaceId, ...result })
      }

      // POST /:slug/apply
      const applyMatch = /^\/([^/]+)\/apply$/.exec(subpath)
      if (req.method === 'POST' && applyMatch) {
        const slug = decodeURIComponent(applyMatch[1])
        const body = await readJsonBody(req)
        const workspaceId = validateWorkspaceId(body.workspaceId)
        const workspace = resolveWorkspace(ctx, workspaceId)
        const result = await applyCheckedRetroProposals(workspace.path, slug, body)
        return send(res, 200, { workspaceId, ...result })
      }

      // GET /:slug?workspaceId=...
      const itemMatch = /^\/([^/]+)$/.exec(subpath)
      if (req.method === 'GET' && itemMatch) {
        const slug = decodeURIComponent(itemMatch[1])
        const workspaceId = validateWorkspaceId(url.searchParams.get('workspaceId'))
        const workspace = resolveWorkspace(ctx, workspaceId)
        const retro = await readRetroReport(workspace.path, slug)
        return send(res, 200, { workspaceId, retro })
      }

      fail(404, '未找到对应的复盘接口')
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
      return send(res, 500, { error: '复盘服务处理失败' })
    }
  }

  return { handler, prefix }
}

/**
 * `dsh` tool so Fresh read-only `/retro` sessions emit severity-sorted diff proposals
 * through the exact same host redaction & `.phytory/artifacts/retros/` persistence pipeline
 * (strictly read-only on target files until human checkbox approval).
 */
export function buildPhytoryRetroTool(ctx) {
  return {
    name: 'phytory_retro_propose',
    description:
      'Persist a Fresh read-only /retro report with redacted logs and severity-sorted checkable diff proposals under .phytory/artifacts/retros/. Never writes target rule files or .git/hooks/ directly.',
    parameters: {
      type: 'object',
      properties: {
        workspaceId: { type: 'string' },
        slug: { type: 'string' },
        title: { type: 'string' },
        sessionLogs: { type: 'array', items: { type: 'string' } },
        customProposals: { type: 'array', items: { type: 'object', additionalProperties: true } },
      },
      required: ['workspaceId'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args) {
      const workspace = resolveWorkspace(ctx, validateWorkspaceId(args?.workspaceId))
      return runFreshReadOnlyRetro(workspace.path, args ?? {}, ctx)
    },
  }
}

export function registerPhytoryRetro(ctx, config = {}) {
  const webServer = safeService(ctx, 'webServer')
  const tools = safeService(ctx, 'tools')
  const { handler, prefix } = createPhytoryRetroHandler(ctx, config)
  const mount = () => {
    const disposers = []
    if (webServer && typeof webServer.register === 'function') {
      disposers.push(webServer.register({ kind: 'prefix', path: prefix, handler }))
    }
    if (tools && typeof tools.register === 'function') {
      disposers.push(tools.register(buildPhytoryRetroTool(ctx)))
    }
    return () => {
      for (const dispose of disposers.reverse()) {
        if (typeof dispose === 'function') dispose()
      }
    }
  }
  if (typeof ctx?.effect === 'function') {
    return ctx.effect(mount, 'phytory retro proposal and brake1 guardrail persistence')
  }
  return mount()
}

export { PHYTORY_RETRO_API_BASE }
