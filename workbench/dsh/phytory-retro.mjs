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
import { createHash } from 'node:crypto'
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
  createDualTransportHandlers,
  failHostRoute as fail,
  hostJsonResponse,
  safeService,
} from './host-utils.mjs'
import { discoverWorkspaceChecks, runBrake1Guardrails } from './phytory-brake1.mjs'
import { writeWorkspaceWikiDigest } from './phytory-wiki.mjs'
import { applyDomainDocProposal } from './phytory-domain-docs.mjs'
import {
  assertSafeWorkspacePath,
  atomicWriteText,
  getWorkspaceGitInfo,
  initPhytoryWorkspace,
  isPhytoryInitialized,
  withSerialLock,
} from './phytory-store.mjs'
import { getOrCreatePhytoryWorkspaceHub } from './phytory-workspace-hub.mjs'

const PHYTORY_RETRO_ROUTE_BASE = '/api/phytory-retro'

const RETRO_SLUG_RE = /^[a-z0-9][a-z0-9-]{1,96}$/i

function sha256Text(text) {
  return createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex')
}

function validateRetroSlug(raw) {
  const slug = typeof raw === 'string' ? raw.trim() : ''
  if (!RETRO_SLUG_RE.test(slug)) {
    fail(400, `无效的复盘标识：${slug}`)
  }
  return slug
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
export async function listRetroReports(workspaceRoot, { workflowHooks = null } = {}) {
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
      if (parsed.ok) reports.push({ ...parsed.report, etag: sha256Text(raw) })
    }
  }
  reports.sort((a, b) => (a.createdAt > b.createdAt ? -1 : a.createdAt < b.createdAt ? 1 : 0))
  const checks = await discoverWorkspaceChecks(workspaceReal)
  const gitInfo = await getWorkspaceGitInfo(workspaceReal)
  return {
    reports,
    checks,
    isGitRepo: Boolean(gitInfo?.isGitRepo),
    workflowHooks: workflowHooks && typeof workflowHooks.summary === 'function'
      ? workflowHooks.summary()
      : [],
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
  return { ...parsed.report, etag: sha256Text(raw) }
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
    retro: { ...report, etag: sha256Text(markdown) },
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
    const relParts = ['.phytory', 'artifacts', 'retros', `${cleanSlug}.md`]
    const { targetPath: retroPath } = await assertSafeWorkspacePath(workspaceReal, relParts)
    const report = await readRetroReport(workspaceReal, cleanSlug)
    const expectedEtag = typeof input.expectedEtag === 'string' && input.expectedEtag.trim()
      ? input.expectedEtag.trim()
      : undefined
    if (expectedEtag && report.etag && expectedEtag !== report.etag) {
      const diskContent = await readFile(retroPath, 'utf8').catch(() => '')
      const err = new HostRouteError(409, '磁盘文件已被外部修改，请先处理冲突')
      err.code = 'ETAG_CONFLICT'
      err.details = {
        code: 'ETAG_CONFLICT',
        workItemId: `retro:${cleanSlug}`,
        relativePath: relParts.join('/'),
        expectedEtag,
        diskEtag: report.etag,
        diskTitle: report.title,
        diskBody: diskContent,
        diskState: 'open',
        diskClaimedBy: null,
        diskContent,
      }
      throw err
    }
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
    report.etag = sha256Text(updatedMd)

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
export async function verifyWorkspaceBrake1Guardrails(workspaceRoot, { workflowHooks = null } = {}) {
  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot)
  return runBrake1Guardrails({
    workspaceRoot: workspaceReal,
    sliceCwd: workspaceReal,
    profile: 'code',
    codeChecks: [],
    workspaceChecksEnabled: true,
    workflowHooks,
  })
}

function buildPhytoryRetroTransportOptions(ctx, config = {}) {
  const prefix = phytoryRetroBasePath(config.mountPrefix)
  const hub = getOrCreatePhytoryWorkspaceHub(ctx, config)
  const workflowHooks = config.workflowHooks ?? config.domainRuntime?.workflowHooks ?? null

  const listHandler = async ({ searchParams }) => {
    const { workspaceId, workspacePath } = hub.resolveHttpWorkspace(searchParams.get('workspaceId'))
    const result = await listRetroReports(workspacePath, { workflowHooks })
    return { workspaceId, ...result }
  }

  const routes = [
    {
      path: '/',
      methods: ['GET'],
      label: 'phytory retro list root',
      handle: listHandler,
    },
    {
      path: '/list',
      methods: ['GET'],
      label: 'phytory retro list',
      handle: listHandler,
    },
    {
      path: '/run',
      methods: ['POST'],
      requestBody: 'buffered',
      label: 'phytory retro run',
      async handle({ readBody }) {
        const body = await readBody()
        const { workspaceId, workspacePath } = hub.resolveHttpWorkspace(body.workspaceId)
        const result = await runFreshReadOnlyRetro(workspacePath, body, ctx)
        const snapshot = await hub.refreshAndBroadcast(workspaceId, workspacePath, { reclaimLeases: false })
        return hostJsonResponse({ workspaceId, ...result, snapshot }, 201)
      },
    },
    {
      path: '/verify-brake1',
      methods: ['POST'],
      requestBody: 'buffered',
      label: 'phytory retro verify brake1',
      async handle({ readBody }) {
        const body = await readBody()
        const { workspaceId, workspacePath } = hub.resolveHttpWorkspace(body.workspaceId)
        const result = await verifyWorkspaceBrake1Guardrails(workspacePath, { workflowHooks })
        return { workspaceId, ...result }
      },
    },
    {
      path: '/:slug/apply',
      methods: ['POST'],
      label: 'phytory retro apply',
      async handle({ params, readBody }) {
        const body = await readBody()
        const { workspaceId, workspacePath } = hub.resolveHttpWorkspace(body.workspaceId)
        const result = await applyCheckedRetroProposals(workspacePath, params.slug, body)
        const snapshot = await hub.refreshAndBroadcast(workspaceId, workspacePath, { reclaimLeases: false })
        return { workspaceId, ...result, snapshot }
      },
    },
    {
      path: '/:slug',
      methods: ['GET'],
      label: 'phytory retro read',
      async handle({ params, searchParams }) {
        const { workspaceId, workspacePath } = hub.resolveHttpWorkspace(searchParams.get('workspaceId'))
        const retro = await readRetroReport(workspacePath, params.slug)
        return { workspaceId, retro }
      },
    },
  ]

  return {
    hub,
    prefix,
    options: {
      basePath: PHYTORY_RETRO_ROUTE_BASE,
      routes,
      mountPrefix: config.mountPrefix,
      trustedHosts: config.trustedHosts,
      notFoundMessage: '未找到对应的复盘接口',
      onUnexpectedError: () => ({ status: 500, body: { error: '复盘服务处理失败' } }),
      webServerLabel: 'phytory retro proposal and brake1 guardrail persistence',
    },
  }
}

export function createPhytoryRetroHandler(ctx, config = {}) {
  const { prefix, options } = buildPhytoryRetroTransportOptions(ctx, config)
  const { nodeHandler, fetchHandler } = createDualTransportHandlers(options)
  return { handler: nodeHandler, fetchHandler, prefix }
}

/**
 * `dsh` tool so Fresh read-only `/retro` sessions emit severity-sorted diff proposals
 * through the exact same host redaction & `.phytory/artifacts/retros/` persistence pipeline
 * (strictly read-only on target files until human checkbox approval), updating the shared
 * workspace truth hub immediately.
 */
export function buildPhytoryRetroTool(ctx, config = {}) {
  const hub = getOrCreatePhytoryWorkspaceHub(ctx, config)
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
    async execute(args, context) {
      const resolved = hub.resolveToolWorkspace({
        workspaceId: args?.workspaceId,
        cwd: context?.cwd,
        allowUnregisteredPath: false,
      })
      const result = await runFreshReadOnlyRetro(resolved.workspacePath, args ?? {}, ctx)
      await hub.refreshAndBroadcast(resolved.workspaceId, resolved.workspacePath, { reclaimLeases: false })
      return result
    },
  }
}

export function registerPhytoryRetro(ctx, config = {}) {
  const { hub, options } = buildPhytoryRetroTransportOptions(ctx, config)
  const disposers = []
  const mounted = hub.mountRouteModule(options)
  disposers.push(mounted.dispose)

  const tools = safeService(ctx, 'tools')
  if (tools && typeof tools.register === 'function') {
    const def = buildPhytoryRetroTool(ctx, config)
    const mountTool = () => tools.register(def)
    disposers.push(
      typeof ctx?.effect === 'function' ? ctx.effect(mountTool, 'phytory retro tool') : mountTool(),
    )
  }

  return () => {
    for (const dispose of disposers.reverse()) {
      if (typeof dispose === 'function') dispose()
    }
  }
}

export { PHYTORY_RETRO_API_BASE }
