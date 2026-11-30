/** Read-only /paper-draft academic gate verification (ADR-0006, Tier2-B). */
import { existsSync } from 'node:fs'
import { evaluatePaperDraftAcademicGate, validatePaperDraftDeliverables } from '../../packages/workbench-protocols/src/phytory-paper-draft-gate-contract.mjs'
import { HostRouteError, failHostRoute as fail, fence, safeService, sendJson as send, trustedHostSet } from './host-utils.mjs'
import { assertSafeWorkspacePath } from './phytory-store.mjs'

const MAX_JSON_BODY = 2 * 1024 * 1024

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

export async function verifyPaperDraftGateOnWorkspace(workspaceRoot, input = {}) {
  const rawSources = Array.isArray(input.upstreamSources) ? input.upstreamSources : []
  const verifiedSources = []

  for (const src of rawSources) {
    if (!src || typeof src !== 'object') continue
    if (src.kind === 'paper-audit' || (typeof src.path === 'string' && /^research\/paper-audits\/.+\.md$/i.test(src.path.trim()))) {
      const rel = String(src.path ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '')
      const parts = rel.split('/').filter(Boolean)
      try {
        const { targetPath } = await assertSafeWorkspacePath(workspaceRoot, parts)
        if (existsSync(targetPath)) {
          verifiedSources.push({ ...src, path: parts.join('/') })
        }
      } catch {
        // Non-existent or unsafe audit path does not count as authoritative evidence.
      }
      continue
    }
    verifiedSources.push(src)
  }

  const gate = evaluatePaperDraftAcademicGate({
    claimSensitive: input.claimSensitive !== false,
    upstreamSources: verifiedSources,
  })

  const deliverables = (typeof input.draftMarkdown === 'string' || typeof input.humanizedMarkdown === 'string')
    ? validatePaperDraftDeliverables({
        draftMarkdown: input.draftMarkdown ?? '',
        humanizedMarkdown: input.humanizedMarkdown ?? '',
      })
    : null

  return { gate, deliverables }
}

function paperDraftGatePath(mountPrefix = '/thoughtdag') {
  const base = typeof mountPrefix === 'string' && mountPrefix.startsWith('/') && mountPrefix.length > 1
    ? mountPrefix.replace(/\/+$/, '')
    : '/thoughtdag'
  return base + '/api/phytory/paper-draft-gate'
}

export function createPaperDraftGateHandler(ctx, config = {}) {
  const path = paperDraftGatePath(config.mountPrefix)
  const trusted = trustedHostSet(config.trustedHosts)
  return async function handlePaperDraftGate(req, res) {
    try {
      const url = new URL(req.url ?? '', 'http://localhost')
      fence(req, trusted, { requireOriginForNonGet: true })
      if (req.method !== 'POST' || url.pathname !== path) {
        return send(res, 404, { error: '未知的学术门禁路由' })
      }
      const body = await readJsonBody(req)
      const workspaceId = validateWorkspaceId(body.workspaceId)
      const workspace = resolveWorkspace(ctx, workspaceId)
      const result = await verifyPaperDraftGateOnWorkspace(workspace.path, body)
      return send(res, 200, { workspaceId, ...result })
    } catch (error) {
      if (error instanceof HostRouteError) return send(res, error.status, { error: error.message })
      return send(res, 500, { error: error instanceof Error ? error.message : '学术门禁复核失败' })
    }
  }
}

export function registerPaperDraftGate(ctx, config = {}) {
  const server = safeService(ctx, 'server')
  if (!server || typeof server.route !== 'function') return () => {}
  const handler = createPaperDraftGateHandler(ctx, config)
  const mount = () => server.route(paperDraftGatePath(config.mountPrefix), handler)
  if (typeof ctx?.effect === 'function') return ctx.effect(mount, 'paper draft academic gate route')
  return mount()
}
