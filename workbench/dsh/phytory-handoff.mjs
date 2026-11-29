/**
 * Host HTTP routes & filesystem facade for `/wait-what` (zero-disk glossary-aligned explanation)
 * and `/handoff` (redacted pointer-only handoff envelopes with runtime default, one-click archive,
 * in-app Fresh top-level session launch, and `$TMPDIR` portable export).
 *
 * Mounts at `/thoughtdag/api/phytory-handoff/*`.
 * Strictly isolated from the append-only human & hypothesis ledgers (ADR-0002).
 */
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, open, readdir, readFile, rename, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import {
  buildHandoffPacket,
  buildWaitWhatExplanation,
  parseHandoffMarkdown,
  phytoryHandoffBasePath,
  renderHandoffMarkdown,
} from '../../packages/workbench-protocols/src/phytory-handoff-contract.mjs'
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
  assertSafeWorkspacePath,
  atomicWriteText,
  initPhytoryWorkspace,
  isPhytoryInitialized,
  withSerialLock,
} from './phytory-store.mjs'

const MAX_JSON_BODY = 1024 * 1024
const SEQ_RE = /^(\d{2,})-(.+)\.md$/i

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

function resolveOptionalWorkspace(ctx, workspaceId) {
  if (typeof workspaceId !== 'string' || !workspaceId.trim()) return null
  if (/[\0/\\]/.test(workspaceId)) fail(400, '无效的 workspaceId')
  const registry = safeService(ctx, 'workspaceRegistry')
  if (!registry || typeof registry.get !== 'function') return null
  const workspace = registry.get(workspaceId.trim())
  if (!workspace || typeof workspace.path !== 'string' || !workspace.path.trim()) return null
  return workspace
}

async function allocateNextSeq(dirPath) {
  await mkdir(dirPath, { recursive: true, mode: 0o755 })
  const entries = await readdir(dirPath).catch(() => [])
  let maxSeq = 0
  for (const name of entries) {
    const m = SEQ_RE.exec(name)
    if (m) {
      const n = Number.parseInt(m[1], 10)
      if (Number.isFinite(n) && n > maxSeq) maxSeq = n
    }
  }
  return String(maxSeq + 1).padStart(2, '0')
}

async function atomicWriteAbsoluteFile(targetPath, content) {
  const dir = join(targetPath, '..')
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const tempPath = join(dir, `.${randomUUID()}.tmp`)
  let handle
  try {
    handle = await open(tempPath, 'wx', 0o600)
    await handle.writeFile(content, 'utf8')
    await handle.sync()
    await handle.close()
    handle = undefined
    await rename(tempPath, targetPath)
  } finally {
    if (handle) await handle.close().catch(() => {})
    await unlink(tempPath).catch(() => {})
  }
  return targetPath
}

/**
 * Zero-disk-write `/wait-what`: reads root `GLOSSARY.md` and optional Learning Track local glossary
 * strictly read-only, never mutates `.phytory/` or creates canvas nodes.
 */
export async function runWaitWhatReadOnly({ workspacePath = null, query = '', contextText = '', learningTrackSlug = null } = {}) {
  let rootGlossaryMarkdown = ''
  let localGlossaryMarkdown = ''

  if (workspacePath) {
    try {
      const { targetPath: rootPath } = await assertSafeWorkspacePath(workspacePath, ['GLOSSARY.md'])
      if (existsSync(rootPath)) {
        rootGlossaryMarkdown = await readFile(rootPath, 'utf8')
      }
    } catch {
      rootGlossaryMarkdown = ''
    }

    if (typeof learningTrackSlug === 'string' && SLUG_RE.test(learningTrackSlug.trim())) {
      const slug = learningTrackSlug.trim()
      const candidates = [
        ['.phytory', 'artifacts', 'learning', slug, 'glossary.md'],
        ['.phytory', 'artifacts', 'learning', slug, 'GLOSSARY.md'],
      ]
      for (const relParts of candidates) {
        try {
          const { targetPath } = await assertSafeWorkspacePath(workspacePath, relParts)
          if (existsSync(targetPath)) {
            localGlossaryMarkdown = await readFile(targetPath, 'utf8')
            break
          }
        } catch {
          // ignore unreadable candidate
        }
      }
    }
  }

  return buildWaitWhatExplanation({
    query,
    contextText,
    rootGlossaryMarkdown,
    localGlossaryMarkdown,
    learningTrackSlug,
  })
}

/**
 * Create a deterministically redacted, pointer-only Handoff Packet.
 * Defaults to `.phytory/runtime/handoffs/` when bound to a workspace (ignored by Git),
 * or `$TMPDIR/phytory-handoffs/` when unbound.
 */
export async function createRuntimeHandoffPacket({ workspacePath = null, workspaceId = null, input = {}, exportTmpDir = null } = {}) {
  const baseSlug = slugifyWorkItemTitle(input.title || 'handoff', 'handoff')

  if (workspacePath) {
    if (!isPhytoryInitialized(workspacePath)) {
      await initPhytoryWorkspace(workspacePath)
    }
    const { workspaceReal } = await assertSafeWorkspacePath(workspacePath)
    const dirParts = ['.phytory', 'runtime', 'handoffs']
    return withSerialLock(`dir:${workspaceReal}:${dirParts.join('/')}`, async () => {
      const { targetPath: dirPath } = await assertSafeWorkspacePath(workspaceReal, dirParts)
      const seq = await allocateNextSeq(dirPath)
      const fileName = `${seq}-${baseSlug}.md`
      const relParts = [...dirParts, fileName]
      const relativePath = relParts.join('/')
      const packet = buildHandoffPacket({
        ...input,
        workspaceId: workspaceId ?? input.workspaceId ?? null,
        workspacePath: workspaceReal,
        storageTier: 'runtime',
        relativePath,
        exportPath: null,
      })
      const markdown = renderHandoffMarkdown(packet)
      const absolutePath = await atomicWriteText(workspaceReal, relParts, markdown)
      return {
        packet,
        markdown,
        storageTier: 'runtime',
        relativePath,
        absolutePath,
        exportPath: null,
      }
    })
  }

  const outRoot = exportTmpDir || join(tmpdir(), 'phytory-handoffs')
  const packetId = typeof input.id === 'string' && input.id.trim() ? input.id.trim() : `ho-${randomUUID().slice(0, 10)}`
  const fileName = `${baseSlug}-${packetId.slice(-6)}.md`
  const exportPath = join(outRoot, fileName)
  const packet = buildHandoffPacket({
    ...input,
    id: packetId,
    workspaceId: null,
    storageTier: 'tmpdir',
    relativePath: null,
    exportPath,
  })
  const markdown = renderHandoffMarkdown(packet)
  await atomicWriteAbsoluteFile(exportPath, markdown)
  return {
    packet,
    markdown,
    storageTier: 'tmpdir',
    relativePath: null,
    absolutePath: exportPath,
    exportPath,
  }
}

async function readWorkspaceHandoffFile(workspacePath, relativePath) {
  if (typeof relativePath !== 'string' || !relativePath.trim()) {
    fail(400, '缺少交接包路径（relativePath）')
  }
  const normalized = relativePath.replaceAll('\\', '/').replace(/^\/+/, '')
  const allowed = normalized.startsWith('.phytory/runtime/handoffs/')
    || normalized.startsWith('.phytory/artifacts/handoffs/')
  if (!allowed) {
    fail(403, '只允许读取 .phytory/runtime/handoffs/ 或 .phytory/artifacts/handoffs/ 下的交接包')
  }
  const parts = normalized.split('/').filter(Boolean)
  const { targetPath } = await assertSafeWorkspacePath(workspacePath, parts)
  if (!existsSync(targetPath)) {
    fail(404, `未找到交接包：${normalized}`)
  }
  const raw = await readFile(targetPath, 'utf8')
  const parsed = parseHandoffMarkdown(raw)
  if (!parsed.ok) {
    fail(400, parsed.error)
  }
  return {
    normalized,
    targetPath,
    raw,
    packet: {
      ...parsed.packet,
      relativePath: normalized,
    },
  }
}

/**
 * One-click archive from `.phytory/runtime/handoffs/<file>` into `.phytory/artifacts/handoffs/<file>`.
 */
export async function archiveRuntimeHandoffPacket({ workspacePath, relativePath }) {
  if (!workspacePath) fail(400, '归档交接包需要绑定本地工作区')
  const { workspaceReal } = await assertSafeWorkspacePath(workspacePath)
  const loaded = await readWorkspaceHandoffFile(workspaceReal, relativePath)
  const fileName = basename(loaded.normalized)
  const destParts = ['.phytory', 'artifacts', 'handoffs', fileName]
  const destRelPath = destParts.join('/')

  return withSerialLock(`file:${workspaceReal}:${destRelPath}`, async () => {
    const archivedPacket = buildHandoffPacket({
      ...loaded.packet,
      storageTier: 'artifact',
      relativePath: destRelPath,
    })
    const markdown = renderHandoffMarkdown(archivedPacket)
    const absolutePath = await atomicWriteText(workspaceReal, destParts, markdown)
    return {
      packet: archivedPacket,
      markdown,
      storageTier: 'artifact',
      relativePath: destRelPath,
      absolutePath,
      sourceRelativePath: loaded.normalized,
    }
  })
}

/**
 * Portable Export Exit: write redacted Markdown handoff to `$TMPDIR` for external sharing or clipboard copy.
 */
export async function exportHandoffToTmpdir({ workspacePath = null, relativePath = null, packetInput = null, exportTmpDir = null } = {}) {
  let packet
  if (workspacePath && relativePath) {
    const loaded = await readWorkspaceHandoffFile(workspacePath, relativePath)
    packet = buildHandoffPacket({
      ...loaded.packet,
      storageTier: loaded.packet.storageTier,
      relativePath: loaded.normalized,
    })
  } else if (packetInput && typeof packetInput === 'object') {
    packet = buildHandoffPacket(packetInput)
  } else {
    fail(400, '导出交接包需要提供 relativePath 或交接包内容')
  }

  const outRoot = exportTmpDir || join(tmpdir(), 'phytory-handoffs')
  const slug = slugifyWorkItemTitle(packet.title || 'handoff', 'handoff')
  const fileName = `${slug}-${packet.id.slice(-6)}.md`
  const exportPath = join(outRoot, fileName)
  const markdown = renderHandoffMarkdown(packet)
  await atomicWriteAbsoluteFile(exportPath, markdown)
  return {
    packet: { ...packet, exportPath },
    markdown,
    exportPath,
    redactionSummary: packet.redactionSummary,
  }
}

export function buildFreshHandoffOpeningPrompt(packet, markdown) {
  const skillsLine = packet.suggestedSkills.map(s => `/${s.skill}`).join('、')
  return [
    '这是一个经宿主脱敏的便携交接包（Handoff Packet）。请直接基于其中的上下文指针与下一步建议在当前干净窗口继续工作，无需回翻旧窗口长流水：',
    '',
    markdown.trim(),
    '',
    `建议技能参考：${skillsLine}`,
  ].join('\n')
}

/**
 * In-App Continuation Exit: create a clean Fresh top-level `dsh` session with workspace `cwd`,
 * pre-load the redacted handoff envelope, and return non-blocking provenance link metadata.
 */
export async function launchFreshHandoffSession(ctx, { workspacePath = null, workspaceId = null, relativePath = null, packetInput = null, sourceNodeId = null, agentPreset = 'standard' } = {}) {
  let packet
  let markdown
  if (workspacePath && relativePath) {
    const loaded = await readWorkspaceHandoffFile(workspacePath, relativePath)
    packet = loaded.packet
    markdown = renderHandoffMarkdown(packet)
  } else if (packetInput && typeof packetInput === 'object') {
    packet = buildHandoffPacket({ ...packetInput, workspaceId: workspaceId ?? packetInput.workspaceId ?? null })
    markdown = renderHandoffMarkdown(packet)
  } else {
    fail(400, '拉起 Fresh 会话续跑需要提供交接包路径或交接包内容')
  }

  const handoffPrompt = buildFreshHandoffOpeningPrompt(packet, markdown)
  const controller = safeService(ctx, 'sessionController')
  const sessions = safeService(ctx, 'sessions')
  let sessionId = null

  if (controller && typeof controller.create === 'function') {
    const created = await controller.create({
      ...(workspacePath ? { cwd: workspacePath } : {}),
      ...(workspaceId ? { workspaceId } : {}),
      agentPreset,
    })
    sessionId = typeof created === 'string' ? created : (created?.sessionId ?? created?.id ?? null)
    if (sessionId && typeof controller.prompt === 'function') {
      await controller.prompt(sessionId, [{ type: 'text', text: handoffPrompt }], 'queue')
    }
  } else if (sessions && typeof sessions.create === 'function') {
    const created = await sessions.create({
      ...(workspacePath ? { cwd: workspacePath } : {}),
      ...(workspaceId ? { workspaceId } : {}),
      agentPreset,
    })
    sessionId = typeof created === 'string' ? created : (created?.sessionId ?? created?.id ?? null)
  } else {
    sessionId = `fresh-handoff-${randomUUID().slice(0, 10)}`
  }

  return {
    sessionId,
    packet,
    markdown,
    handoffPrompt,
    provenance: {
      edgeRole: 'provenance',
      sourceNodeId: sourceNodeId ?? packet.sourceNodeId ?? null,
      sourceSessionId: packet.sourceSessionId ?? null,
      handoffPath: packet.relativePath ?? packet.exportPath ?? null,
    },
  }
}

async function listWorkspaceHandoffs(workspacePath) {
  const { workspaceReal } = await assertSafeWorkspacePath(workspacePath)
  const tiers = [
    { tier: 'runtime', parts: ['.phytory', 'runtime', 'handoffs'] },
    { tier: 'artifact', parts: ['.phytory', 'artifacts', 'handoffs'] },
  ]
  const items = []
  for (const { tier, parts } of tiers) {
    const { targetPath } = await assertSafeWorkspacePath(workspaceReal, parts)
    if (!existsSync(targetPath)) continue
    const entries = await readdir(targetPath, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.md') || entry.name.startsWith('.')) continue
      const relPath = [...parts, entry.name].join('/')
      const raw = await readFile(join(targetPath, entry.name), 'utf8').catch(() => '')
      const parsed = parseHandoffMarkdown(raw)
      if (parsed.ok) {
        items.push({
          ...parsed.packet,
          storageTier: tier,
          relativePath: relPath,
        })
      }
    }
  }
  items.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
  return items
}

export function createPhytoryHandoffHandler(ctx, config = {}) {
  const prefix = phytoryHandoffBasePath(config.mountPrefix)
  const trusted = trustedHostSet(config.trustedHosts)
  const exportTmpDir = typeof config.exportTmpDir === 'string' && config.exportTmpDir.trim()
    ? config.exportTmpDir.trim()
    : null

  const handler = async function handlePhytoryHandoff(req, res) {
    try {
      const url = new URL(req.url ?? '', 'http://localhost')
      const subpath = url.pathname.startsWith(prefix) ? (url.pathname.slice(prefix.length) || '/') : url.pathname
      fence(req, trusted, { requireOriginForNonGet: true })

      // POST /wait-what (strictly zero-disk-write, zero-new-node plain Chinese glossary explanation)
      if (req.method === 'POST' && subpath === '/wait-what') {
        const body = await readJsonBody(req)
        const workspace = resolveOptionalWorkspace(ctx, body.workspaceId)
        const result = await runWaitWhatReadOnly({
          workspacePath: workspace?.path ?? null,
          query: typeof body.query === 'string' ? body.query : '',
          contextText: typeof body.contextText === 'string' ? body.contextText : '',
          learningTrackSlug: typeof body.learningTrackSlug === 'string' ? body.learningTrackSlug : null,
        })
        return send(res, 200, { ok: true, ...result })
      }

      // GET /list?workspaceId=...
      if (req.method === 'GET' && subpath === '/list') {
        const workspaceId = url.searchParams.get('workspaceId')
        const workspace = resolveOptionalWorkspace(ctx, workspaceId)
        if (!workspace) return send(res, 200, { items: [] })
        const items = await listWorkspaceHandoffs(workspace.path)
        return send(res, 200, { items })
      }

      // POST /create
      if (req.method === 'POST' && subpath === '/create') {
        const body = await readJsonBody(req)
        const workspace = resolveOptionalWorkspace(ctx, body.workspaceId)
        const created = await createRuntimeHandoffPacket({
          workspacePath: workspace?.path ?? null,
          workspaceId: workspace?.id ?? null,
          input: body,
          exportTmpDir,
        })
        return send(res, 201, created)
      }

      // POST /archive (one-click archive from .phytory/runtime/handoffs/ -> .phytory/artifacts/handoffs/)
      if (req.method === 'POST' && subpath === '/archive') {
        const body = await readJsonBody(req)
        const workspace = resolveOptionalWorkspace(ctx, body.workspaceId)
        if (!workspace) fail(400, '归档交接包需要有效的本地工作区')
        const archived = await archiveRuntimeHandoffPacket({
          workspacePath: workspace.path,
          relativePath: body.relativePath,
        })
        return send(res, 200, archived)
      }

      // POST /export (portable export to $TMPDIR + redacted Markdown for clipboard copy)
      if (req.method === 'POST' && subpath === '/export') {
        const body = await readJsonBody(req)
        const workspace = resolveOptionalWorkspace(ctx, body.workspaceId)
        const exported = await exportHandoffToTmpdir({
          workspacePath: workspace?.path ?? null,
          relativePath: body.relativePath ?? null,
          packetInput: body.packet ?? null,
          exportTmpDir,
        })
        return send(res, 200, exported)
      }

      // POST /continue (launch Fresh top-level session with provenance reference metadata)
      if (req.method === 'POST' && subpath === '/continue') {
        const body = await readJsonBody(req)
        const workspace = resolveOptionalWorkspace(ctx, body.workspaceId)
        const launched = await launchFreshHandoffSession(ctx, {
          workspacePath: workspace?.path ?? null,
          workspaceId: workspace?.id ?? null,
          relativePath: body.relativePath ?? null,
          packetInput: body.packet ?? null,
          sourceNodeId: typeof body.sourceNodeId === 'string' ? body.sourceNodeId : null,
          agentPreset: typeof body.agentPreset === 'string' && body.agentPreset.trim() ? body.agentPreset.trim() : 'standard',
        })
        return send(res, 201, launched)
      }

      fail(404, '未找到对应的交接或白话解释接口')
    } catch (error) {
      if (error instanceof HostRouteError) {
        return send(
          res,
          error.status,
          { error: error.message, ...(error.code ? { code: error.code } : {}) },
          error.headers,
        )
      }
      return send(res, 500, { error: error instanceof Error ? error.message : '交接服务处理失败' })
    }
  }

  return { handler }
}

export function registerPhytoryHandoff(ctx, config = {}) {
  const webServer = safeService(ctx, 'webServer')
  if (!webServer || typeof webServer.register !== 'function') {
    return () => {}
  }
  const prefix = phytoryHandoffBasePath(config.mountPrefix)
  const { handler } = createPhytoryHandoffHandler(ctx, config)
  const mount = () => {
    const unregister = webServer.register({ kind: 'prefix', path: prefix, handler })
    return () => {
      if (typeof unregister === 'function') unregister()
    }
  }
  if (typeof ctx?.effect === 'function') {
    return ctx.effect(mount, 'phytory wait-what and handoff routes')
  }
  return mount()
}
