/**
 * Host atomic Domain Modeling writeback (`GLOSSARY.md` & `docs/adr/`),
 * conflict hard-block guard, one-click undo receipts, and dsh tool registration
 * (Spec #33, Ticket #39; reusable by Ticket #40 & #45).
 *
 * Mounts `/thoughtdag/api/phytory/domain-docs/*`:
 *   - GET  /thoughtdag/api/phytory/domain-docs?workspaceId=...
 *   - POST /thoughtdag/api/phytory/domain-docs/check
 *   - POST /thoughtdag/api/phytory/domain-docs/apply
 *   - POST /thoughtdag/api/phytory/domain-docs/undo
 */
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import {
  DOMAIN_DOC_API_BASE,
  DOMAIN_DOC_RECEIPT_SCHEMA,
  DOMAIN_DOC_TOOL_NAME,
  allocateNextAdrFileName,
  applyGlossaryProposalToMarkdown,
  buildAdrDocument,
  computeDomainDocDiff,
  evaluateAdrProposal,
  evaluateGlossaryProposal,
  markAdrAsSuperseded,
  parseAdrDocument,
  parseGlossaryMarkdown,
  validateDomainDocProposal,
} from '../../packages/workbench-protocols/src/phytory-domain-docs.mjs'
import {
  HostRouteError,
  failHostRoute as fail,
  fence,
  safeService,
  sendJson as send,
  trustedHostSet,
} from './host-utils.mjs'
import {
  assertSafeWorkspacePath,
  atomicWriteText,
  withSerialLock,
} from './phytory-store.mjs'

const MAX_JSON_BODY = 1024 * 1024
const RECEIPTS_BY_WORKSPACE = new Map()

function getWorkspaceReceiptStore(workspaceReal) {
  let list = RECEIPTS_BY_WORKSPACE.get(workspaceReal)
  if (!list) {
    list = []
    RECEIPTS_BY_WORKSPACE.set(workspaceReal, list)
  }
  return list
}

function publicReceipt(record) {
  return {
    schema_version: DOMAIN_DOC_RECEIPT_SCHEMA,
    receiptId: record.receiptId,
    appliedAt: record.appliedAt,
    target: record.target,
    action: record.action,
    summary: record.summary,
    relativePath: record.relativePath,
    ...(record.secondaryPath ? { secondaryPath: record.secondaryPath } : {}),
    ...(record.supersededAdr ? { supersededAdr: record.supersededAdr } : {}),
    diff: record.diff,
    ...(record.nodeId ? { nodeId: record.nodeId } : {}),
    ...(record.sessionId ? { sessionId: record.sessionId } : {}),
    undone: Boolean(record.undone),
  }
}

async function readGlossaryText(workspaceReal) {
  const { targetPath } = await assertSafeWorkspacePath(workspaceReal, ['GLOSSARY.md'])
  if (!existsSync(targetPath)) {
    return { existed: false, content: '' }
  }
  const content = await readFile(targetPath, 'utf8')
  return { existed: true, content }
}

async function readAllAdrDocuments(workspaceReal) {
  const { targetPath: adrDir } = await assertSafeWorkspacePath(workspaceReal, ['docs', 'adr'])
  if (!existsSync(adrDir)) return []
  const entries = await readdir(adrDir, { withFileTypes: true }).catch(() => [])
  const docs = []
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.md')) continue
    if (entry.isSymbolicLink()) continue
    const { targetPath } = await assertSafeWorkspacePath(workspaceReal, ['docs', 'adr', entry.name])
    const raw = await readFile(targetPath, 'utf8')
    docs.push(parseAdrDocument(entry.name, raw))
  }
  docs.sort((a, b) => a.fileName.localeCompare(b.fileName))
  return docs
}

/**
 * Inspect root `GLOSSARY.md` terms, `docs/adr/` documents, and recorded receipts.
 */
export async function inspectDomainDocs(workspaceRoot, filters = {}) {
  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot)
  const [glossaryFile, adrs] = await Promise.all([
    readGlossaryText(workspaceReal),
    readAllAdrDocuments(workspaceReal),
  ])
  const terms = parseGlossaryMarkdown(glossaryFile.content)
  let receipts = getWorkspaceReceiptStore(workspaceReal)
  if (typeof filters.nodeId === 'string' && filters.nodeId.trim()) {
    receipts = receipts.filter(r => r.nodeId === filters.nodeId.trim())
  }
  if (typeof filters.sessionId === 'string' && filters.sessionId.trim()) {
    receipts = receipts.filter(r => r.sessionId === filters.sessionId.trim())
  }
  return {
    workspacePath: workspaceReal,
    hasGlossary: glossaryFile.existed,
    glossaryTerms: terms,
    adrs: adrs.map(adr => ({
      fileName: adr.fileName,
      relativePath: adr.relativePath,
      number: adr.number,
      slug: adr.slug,
      title: adr.title,
      status: adr.status,
      supersedes: adr.supersedes,
      supersededBy: adr.supersededBy,
    })),
    receipts: receipts.map(publicReceipt),
  }
}

/**
 * Dry-run conflict & diff evaluation without mutating disk files.
 */
export async function evaluateDomainDocProposal(workspaceRoot, rawProposal) {
  const validated = validateDomainDocProposal(rawProposal)
  if (!validated.ok) {
    throw new HostRouteError(400, validated.error)
  }
  const proposal = validated.proposal
  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot)

  if (proposal.target === 'glossary') {
    const glossaryFile = await readGlossaryText(workspaceReal)
    const evalResult = evaluateGlossaryProposal(glossaryFile.content, proposal)
    const previewAfter = applyGlossaryProposalToMarkdown(glossaryFile.content, proposal, { authorizeRevision: true })
    return {
      ok: !evalResult.hasConflict,
      hasConflict: evalResult.hasConflict,
      conflicts: evalResult.conflicts,
      targetPath: 'GLOSSARY.md',
      previewDiff: computeDomainDocDiff(glossaryFile.content, previewAfter),
      proposal,
    }
  }

  const adrs = await readAllAdrDocuments(workspaceReal)
  const evalResult = evaluateAdrProposal(adrs, proposal)
  const nextFileName = allocateNextAdrFileName(adrs, proposal.adrSlug || proposal.adrTitle)
  const supersedes = evalResult.conflicts[0]?.adrFileName ?? proposal.supersedesAdr ?? null
  const previewAfter = buildAdrDocument({
    title: proposal.adrTitle,
    decision: proposal.adrDecision,
    consideredOptions: proposal.consideredOptions,
    consequences: proposal.consequences,
    supersedes,
  })
  return {
    ok: !evalResult.hasConflict,
    hasConflict: evalResult.hasConflict,
    conflicts: evalResult.conflicts,
    targetPath: `docs/adr/${nextFileName}`,
    previewDiff: computeDomainDocDiff('', previewAfter),
    proposal,
  }
}

/**
 * Atomically apply a validated Glossary or ADR proposal to workspace-root docs.
 * Hard-blocks with `409 DOMAIN_DOC_CONFLICT` if a conflict is detected and not explicitly authorized.
 */
export async function applyDomainDocProposal(workspaceRoot, rawProposal, options = {}) {
  const validated = validateDomainDocProposal(rawProposal)
  if (!validated.ok) {
    throw new HostRouteError(400, validated.error)
  }
  const proposal = validated.proposal
  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot)
  const lockKey = `domain-docs:${workspaceReal}`

  return withSerialLock(lockKey, async () => {
    const receiptId = `rcpt-${randomUUID().slice(0, 10)}`
    const appliedAt = new Date().toISOString()

    if (proposal.target === 'glossary') {
      const glossaryFile = await readGlossaryText(workspaceReal)
      const evalResult = evaluateGlossaryProposal(glossaryFile.content, proposal)
      if (evalResult.hasConflict && options.authorizeRevision !== true) {
        const err = new HostRouteError(409, evalResult.conflicts[0].message)
        err.code = 'DOMAIN_DOC_CONFLICT'
        err.details = {
          code: 'DOMAIN_DOC_CONFLICT',
          target: 'glossary',
          conflicts: evalResult.conflicts,
          requiresAuthorization: 'authorizeRevision',
        }
        throw err
      }

      const nextContent = applyGlossaryProposalToMarkdown(glossaryFile.content, proposal, {
        authorizeRevision: options.authorizeRevision === true,
      })
      await atomicWriteText(workspaceReal, ['GLOSSARY.md'], nextContent)

      const action = evalResult.hasConflict ? 'revise' : 'add'
      const record = {
        receiptId,
        appliedAt,
        target: 'glossary',
        action,
        summary: action === 'revise'
          ? `修订术语「${proposal.term}」（GLOSSARY.md）`
          : `新增术语「${proposal.term}」（GLOSSARY.md）`,
        relativePath: 'GLOSSARY.md',
        diff: computeDomainDocDiff(glossaryFile.content, nextContent),
        beforeSnapshots: [
          {
            relativePath: 'GLOSSARY.md',
            parts: ['GLOSSARY.md'],
            existed: glossaryFile.existed,
            content: glossaryFile.content,
          },
        ],
        nodeId: typeof options.nodeId === 'string' && options.nodeId.trim() ? options.nodeId.trim() : null,
        sessionId: typeof options.sessionId === 'string' && options.sessionId.trim() ? options.sessionId.trim() : null,
        undone: false,
      }
      getWorkspaceReceiptStore(workspaceReal).push(record)
      return { receipt: publicReceipt(record) }
    }

    // ADR writeback
    const adrs = await readAllAdrDocuments(workspaceReal)
    const evalResult = evaluateAdrProposal(adrs, proposal)
    if (evalResult.hasConflict && options.authorizeSupersede !== true) {
      const err = new HostRouteError(409, evalResult.conflicts[0].message)
      err.code = 'DOMAIN_DOC_CONFLICT'
      err.details = {
        code: 'DOMAIN_DOC_CONFLICT',
        target: 'adr',
        conflicts: evalResult.conflicts,
        requiresAuthorization: 'authorizeSupersede',
      }
      throw err
    }

    const { targetPath: adrDir } = await assertSafeWorkspacePath(workspaceReal, ['docs', 'adr'])
    await mkdir(adrDir, { recursive: true, mode: 0o755 })

    const nextFileName = allocateNextAdrFileName(adrs, proposal.adrSlug || proposal.adrTitle)
    const conflictAdrName = evalResult.conflicts[0]?.adrFileName ?? proposal.supersedesAdr ?? null
    const supersededTarget = conflictAdrName
      ? adrs.find(item => item.fileName === conflictAdrName) ?? null
      : null

    const newAdrContent = buildAdrDocument({
      title: proposal.adrTitle,
      decision: proposal.adrDecision,
      consideredOptions: proposal.consideredOptions,
      consequences: proposal.consequences,
      supersedes: supersededTarget ? supersededTarget.fileName : null,
    })

    const beforeSnapshots = [
      {
        relativePath: `docs/adr/${nextFileName}`,
        parts: ['docs', 'adr', nextFileName],
        existed: false,
        content: '',
      },
    ]

    await atomicWriteText(workspaceReal, ['docs', 'adr', nextFileName], newAdrContent)

    let secondaryPath = null
    if (supersededTarget) {
      beforeSnapshots.push({
        relativePath: supersededTarget.relativePath,
        parts: ['docs', 'adr', supersededTarget.fileName],
        existed: true,
        content: supersededTarget.raw,
      })
      const updatedOld = markAdrAsSuperseded(supersededTarget.raw, nextFileName)
      await atomicWriteText(workspaceReal, ['docs', 'adr', supersededTarget.fileName], updatedOld)
      secondaryPath = supersededTarget.relativePath
    }

    const action = supersededTarget ? 'supersede' : 'add'
    const record = {
      receiptId,
      appliedAt,
      target: 'adr',
      action,
      summary: supersededTarget
        ? `新建 ADR「${proposal.adrTitle}」（${nextFileName}），并将 ${supersededTarget.fileName} 标为 superseded`
        : `新增 ADR「${proposal.adrTitle}」（${nextFileName}）`,
      relativePath: `docs/adr/${nextFileName}`,
      secondaryPath,
      supersededAdr: supersededTarget?.fileName ?? null,
      diff: computeDomainDocDiff('', newAdrContent),
      beforeSnapshots,
      nodeId: typeof options.nodeId === 'string' && options.nodeId.trim() ? options.nodeId.trim() : null,
      sessionId: typeof options.sessionId === 'string' && options.sessionId.trim() ? options.sessionId.trim() : null,
      undone: false,
    }
    getWorkspaceReceiptStore(workspaceReal).push(record)
    return { receipt: publicReceipt(record) }
  })
}

/**
 * Atomically undo a previously applied domain doc receipt (restoring prior content or removing newly created ADR).
 */
export async function undoDomainDocReceipt(workspaceRoot, receiptId) {
  if (typeof receiptId !== 'string' || !receiptId.trim()) {
    throw new HostRouteError(400, '撤回操作需要有效的 receiptId')
  }
  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot)
  const lockKey = `domain-docs:${workspaceReal}`

  return withSerialLock(lockKey, async () => {
    const store = getWorkspaceReceiptStore(workspaceReal)
    const record = store.find(item => item.receiptId === receiptId.trim())
    if (!record) {
      throw new HostRouteError(404, `未找到对应的领域模型更新回执：${receiptId}`)
    }
    if (record.undone) {
      return { receipt: publicReceipt(record), restoredPaths: [] }
    }

    const restoredPaths = []
    for (const snap of record.beforeSnapshots) {
      const { targetPath } = await assertSafeWorkspacePath(workspaceReal, snap.parts)
      if (snap.existed) {
        await atomicWriteText(workspaceReal, snap.parts, snap.content)
      } else if (existsSync(targetPath)) {
        await unlink(targetPath)
      }
      restoredPaths.push(snap.relativePath)
    }

    record.undone = true
    return {
      receipt: publicReceipt(record),
      restoredPaths,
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

export function createPhytoryDomainDocsHandler(ctx, config = {}) {
  const mountPrefix = typeof config.mountPrefix === 'string' && config.mountPrefix.startsWith('/')
    ? config.mountPrefix.replace(/\/+$/, '')
    : '/thoughtdag'
  const prefix = `${mountPrefix}/api/phytory/domain-docs`
  const trusted = trustedHostSet(config.trustedHosts)

  const handler = async function handlePhytoryDomainDocs(req, res) {
    try {
      const url = new URL(req.url ?? '', 'http://localhost')
      const subpath = url.pathname.startsWith(prefix) ? (url.pathname.slice(prefix.length) || '/') : url.pathname
      fence(req, trusted, { requireOriginForNonGet: true })

      if (req.method === 'GET' && (subpath === '/' || subpath === '')) {
        const workspaceId = validateWorkspaceId(url.searchParams.get('workspaceId'))
        const workspace = resolveWorkspace(ctx, workspaceId)
        const result = await inspectDomainDocs(workspace.path, {
          nodeId: url.searchParams.get('nodeId'),
          sessionId: url.searchParams.get('sessionId'),
        })
        return send(res, 200, { workspaceId, ...result })
      }

      if (req.method === 'POST' && subpath === '/check') {
        const body = await readJsonBody(req)
        const workspaceId = validateWorkspaceId(body.workspaceId)
        const workspace = resolveWorkspace(ctx, workspaceId)
        const evaluation = await evaluateDomainDocProposal(workspace.path, body.proposal ?? body)
        return send(res, 200, evaluation)
      }

      if (req.method === 'POST' && subpath === '/apply') {
        const body = await readJsonBody(req)
        const workspaceId = validateWorkspaceId(body.workspaceId)
        const workspace = resolveWorkspace(ctx, workspaceId)
        const result = await applyDomainDocProposal(workspace.path, body.proposal ?? body, {
          authorizeRevision: body.authorizeRevision === true,
          authorizeSupersede: body.authorizeSupersede === true,
          nodeId: body.nodeId,
          sessionId: body.sessionId,
        })
        return send(res, 200, result)
      }

      if (req.method === 'POST' && subpath === '/undo') {
        const body = await readJsonBody(req)
        const workspaceId = validateWorkspaceId(body.workspaceId)
        const workspace = resolveWorkspace(ctx, workspaceId)
        const result = await undoDomainDocReceipt(workspace.path, body.receiptId)
        return send(res, 200, result)
      }

      fail(404, '未找到对应的领域文档接口')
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
      return send(res, 500, { error: '领域模型文档服务处理失败' })
    }
  }

  return { handler, prefix }
}

export function buildDomainDocUpdateTool(ctx) {
  return {
    name: DOMAIN_DOC_TOOL_NAME,
    description: [
      'Atomically append/revise a domain term in workspace-root GLOSSARY.md or record an ADR in docs/adr/.',
      'Hard-blocks on conflicts with existing terms or accepted ADRs unless authorizeRevision / authorizeSupersede is explicitly confirmed by the user.',
    ].join(' '),
    parameters: {
      type: 'object',
      properties: {
        workspaceId: { type: 'string' },
        target: { type: 'string', enum: ['glossary', 'adr'] },
        action: { type: 'string', enum: ['add', 'revise', 'supersede'] },
        term: { type: 'string' },
        section: { type: 'string' },
        definition: { type: 'string' },
        avoid: { type: 'array', items: { type: 'string' } },
        adrTitle: { type: 'string' },
        adrSlug: { type: 'string' },
        adrDecision: { type: 'string' },
        consideredOptions: { type: 'array', items: { type: 'string' } },
        consequences: { type: 'array', items: { type: 'string' } },
        conflictsWithAdr: { type: 'string' },
        supersedesAdr: { type: 'string' },
        authorizeRevision: { type: 'boolean' },
        authorizeSupersede: { type: 'boolean' },
      },
      required: ['workspaceId', 'target'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args) {
      const workspace = resolveWorkspace(ctx, validateWorkspaceId(args.workspaceId))
      return applyDomainDocProposal(workspace.path, args, {
        authorizeRevision: args.authorizeRevision === true,
        authorizeSupersede: args.authorizeSupersede === true,
      })
    },
  }
}

export function registerPhytoryDomainDocs(ctx, config = {}) {
  const webServer = safeService(ctx, 'webServer')
  const tools = safeService(ctx, 'tools')
  const { handler, prefix } = createPhytoryDomainDocsHandler(ctx, config)
  const mount = () => {
    const disposers = []
    if (webServer && typeof webServer.register === 'function') {
      disposers.push(webServer.register({ kind: 'prefix', path: prefix, handler }))
    }
    if (tools && typeof tools.register === 'function') {
      disposers.push(tools.register(buildDomainDocUpdateTool(ctx)))
    }
    return () => {
      for (const dispose of disposers.reverse()) {
        if (typeof dispose === 'function') dispose()
      }
    }
  }
  if (typeof ctx?.effect === 'function') {
    return ctx.effect(mount, 'phytory domain docs atomic writeback and conflict guard')
  }
  return mount()
}

export { DOMAIN_DOC_API_BASE }
