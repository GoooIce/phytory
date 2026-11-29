/**
 * Host HTTP routes for Writing Trilogy (`writing-fragments`, `writing-beats`, `writing-shape`)
 * pure Markdown persistence, `.phytory/runtime/writing/` sidecar state, `etag` manual-edit
 * protection, and `/paper-draft` academic gate verification (`/thoughtdag/api/phytory/writing/*`).
 *
 * Strictly isolated from `.phytory/work/` and from append-only human & hypothesis ledgers (ADR-0006).
 */
import { phytoryWritingBasePath } from '../../packages/workbench-protocols/src/phytory-writing-contract.mjs'
import {
  HostRouteError,
  failHostRoute as fail,
  fence,
  safeService,
  sendJson as send,
  trustedHostSet,
} from './host-utils.mjs'
import {
  gatherFragmentsToPool,
  getWritingProjectState,
  initWritingProject,
  listWritingProjects,
  proposeCandidateBeatRound,
  selectCandidateBeatAndAppend,
  updateWritingGroundingOrPaths,
  verifyPaperDraftGateOnWorkspace,
  writeWritingProjectDocument,
} from './phytory-writing-store.mjs'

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

export function createPhytoryWritingHandler(ctx, config = {}) {
  const prefix = phytoryWritingBasePath(config.mountPrefix)
  const trusted = trustedHostSet(config.trustedHosts)

  return async function handlePhytoryWriting(req, res) {
    try {
      const url = new URL(req.url ?? '', 'http://localhost')
      const subpath = url.pathname.startsWith(prefix) ? (url.pathname.slice(prefix.length) || '/') : url.pathname

      fence(req, trusted, { requireOriginForNonGet: true })

      // GET /state?workspaceId=...&slug=...
      if (req.method === 'GET' && subpath === '/state') {
        const workspaceId = validateWorkspaceId(url.searchParams.get('workspaceId'))
        const workspace = resolveWorkspace(ctx, workspaceId)
        const slug = url.searchParams.get('slug')
        if (!slug) {
          const projects = await listWritingProjects(workspace.path)
          return send(res, 200, { workspaceId, projects })
        }
        const data = await getWritingProjectState(workspace.path, slug)
        return send(res, 200, { workspaceId, ...data })
      }

      // POST /init
      if (req.method === 'POST' && subpath === '/init') {
        const body = await readJsonBody(req)
        const workspaceId = validateWorkspaceId(body.workspaceId)
        const workspace = resolveWorkspace(ctx, workspaceId)
        const result = await initWritingProject(workspace.path, body)
        return send(res, 200, { workspaceId, ...result })
      }

      // POST /write
      if (req.method === 'POST' && subpath === '/write') {
        const body = await readJsonBody(req)
        const workspaceId = validateWorkspaceId(body.workspaceId)
        const workspace = resolveWorkspace(ctx, workspaceId)
        const result = await writeWritingProjectDocument(workspace.path, body)
        return send(res, 200, { workspaceId, ...result })
      }

      // POST /gather
      if (req.method === 'POST' && subpath === '/gather') {
        const body = await readJsonBody(req)
        const workspaceId = validateWorkspaceId(body.workspaceId)
        const workspace = resolveWorkspace(ctx, workspaceId)
        const result = await gatherFragmentsToPool(workspace.path, body)
        return send(res, 200, { workspaceId, ...result })
      }

      // POST /beats/propose
      if (req.method === 'POST' && subpath === '/beats/propose') {
        const body = await readJsonBody(req)
        const workspaceId = validateWorkspaceId(body.workspaceId)
        const workspace = resolveWorkspace(ctx, workspaceId)
        const result = await proposeCandidateBeatRound(workspace.path, body)
        return send(res, 200, { workspaceId, ...result })
      }

      // POST /beats/select
      if (req.method === 'POST' && subpath === '/beats/select') {
        const body = await readJsonBody(req)
        const workspaceId = validateWorkspaceId(body.workspaceId)
        const workspace = resolveWorkspace(ctx, workspaceId)
        const result = await selectCandidateBeatAndAppend(workspace.path, body)
        return send(res, 200, { workspaceId, ...result })
      }

      // PATCH /grounding
      if (req.method === 'PATCH' && subpath === '/grounding') {
        const body = await readJsonBody(req)
        const workspaceId = validateWorkspaceId(body.workspaceId)
        const workspace = resolveWorkspace(ctx, workspaceId)
        const result = await updateWritingGroundingOrPaths(workspace.path, body)
        return send(res, 200, { workspaceId, ...result })
      }

      // POST /paper-draft-gate
      if (req.method === 'POST' && subpath === '/paper-draft-gate') {
        const body = await readJsonBody(req)
        const workspaceId = validateWorkspaceId(body.workspaceId)
        const workspace = resolveWorkspace(ctx, workspaceId)
        const result = await verifyPaperDraftGateOnWorkspace(workspace.path, body)
        return send(res, 200, { workspaceId, ...result })
      }

      return send(res, 404, { error: `未知的写作路由：${subpath}` })
    } catch (error) {
      if (error instanceof HostRouteError) {
        return send(res, error.status, {
          error: error.message,
          ...(error.details ?? {}),
        })
      }
      return send(res, 500, {
        error: error instanceof Error ? error.message : '写作门面处理请求失败',
      })
    }
  }
}

export function registerPhytoryWriting(ctx, config = {}) {
  const server = safeService(ctx, 'server')
  if (!server || typeof server.route !== 'function') return () => {}
  const basePath = phytoryWritingBasePath(config.mountPrefix)
  const handler = createPhytoryWritingHandler(ctx, config)
  const mount = () => {
    const disposeBase = server.route(basePath, handler)
    const disposeSub = server.route(`${basePath}/*`, handler)
    return () => {
      if (typeof disposeSub === 'function') disposeSub()
      if (typeof disposeBase === 'function') disposeBase()
    }
  }
  if (typeof ctx?.effect === 'function') {
    return ctx.effect(mount, 'phytory writing trilogy routes')
  }
  return mount()
}
