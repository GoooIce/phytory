/** Read-only /paper-draft academic gate verification (ADR-0006, Tier2-B). */
import { existsSync } from 'node:fs'
import { evaluatePaperDraftAcademicGate, validatePaperDraftDeliverables } from '../../packages/workbench-protocols/src/phytory-paper-draft-gate-contract.mjs'
import {
  HostRouteError,
  fence,
  readJsonBody,
  resolveWorkspace,
  safeService,
  sendJson as send,
  trustedHostSet,
  validateWorkspaceId,
} from './host-utils.mjs'
import { assertSafeWorkspacePath } from './phytory-store.mjs'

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
