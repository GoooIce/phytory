/**
 * Host HTTP routes & dsh tools for `/triage` (`/thoughtdag/api/phytory-triage/*`).
 *
 * Strictly isolated from the append-only human & hypothesis ledgers (ADR-0002).
 */
import {
  phytoryTriageBasePath,
  TRIAGE_CATEGORIES,
  TRIAGE_EXIT_TARGETS,
  TRIAGE_WONTFIX_REASONS,
} from '../../packages/workbench-protocols/src/phytory-triage-contract.mjs'
import { TRIAGE_STATES } from '../../packages/workbench-protocols/src/phytory-work-contract.mjs'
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
  deriveQuestionnaireFromTriage,
  finalizeTriageItem,
  intakeTriageItem,
  runTriageDeduplication,
  transitionTriageExit,
} from './phytory-triage-store.mjs'
import { getSharedWorkflowHooksRegistry } from './workflow-hooks.mjs'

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

export function createPhytoryTriageHandler(ctx, config = {}) {
  const prefix = phytoryTriageBasePath(config.mountPrefix)
  const trusted = trustedHostSet(config.trustedHosts)

  const handler = async function handlePhytoryTriage(req, res) {
    try {
      const url = new URL(req.url ?? '', 'http://localhost')
      const subpath = url.pathname.startsWith(prefix) ? (url.pathname.slice(prefix.length) || '/') : url.pathname

      fence(req, trusted, { requireOriginForNonGet: true })

      // POST /analyze — Step 1+2 4-source dedup + dual-domain 3-category classification
      if (req.method === 'POST' && subpath === '/analyze') {
        const body = await readJsonBody(req)
        const workspaceId = validateWorkspaceId(body.workspaceId)
        const workspace = resolveWorkspace(ctx, workspaceId)
        const mergedMatchers = getSharedWorkflowHooksRegistry().getTriageMatchers(body.extraMatchers)
        const result = await runTriageDeduplication(workspace.path, {
          ...body,
          extraMatchers: mergedMatchers,
        })
        return send(res, 200, {
          ...result,
          domainTriageMatchers: mergedMatchers.filter(m => Boolean(m.packId)),
        })
      }

      // POST /intake — Interactive /triage creation with strict 5-state validation
      if (req.method === 'POST' && subpath === '/intake') {
        const body = await readJsonBody(req)
        const workspaceId = validateWorkspaceId(body.workspaceId)
        const workspace = resolveWorkspace(ctx, workspaceId)
        const { item, analysis } = await intakeTriageItem(workspace.path, body)
        const snapshot = await rebuildPhytoryIndex(workspace.path, workspaceId, { reclaimLeases: false })
        return send(res, 201, { item, analysis, snapshot })
      }

      // POST /finalize — Step 5 persist state, Brief, Triage Notes, and out-of-scope memory guard
      if (req.method === 'POST' && subpath === '/finalize') {
        const body = await readJsonBody(req)
        const workspaceId = validateWorkspaceId(body.workspaceId)
        const workItemId = typeof body.workItemId === 'string' ? body.workItemId.trim() : ''
        if (!workItemId) fail(400, '缺少接诊单 workItemId')
        const workspace = resolveWorkspace(ctx, workspaceId)
        const result = await finalizeTriageItem(workspace.path, workItemId, body)
        const snapshot = await rebuildPhytoryIndex(workspace.path, workspaceId, { reclaimLeases: false })
        return send(res, 200, { ...result, snapshot })
      }

      // POST /questionnaire — One-click derive Discovery Questionnaire from needs-info triage item
      if (req.method === 'POST' && subpath === '/questionnaire') {
        const body = await readJsonBody(req)
        const workspaceId = validateWorkspaceId(body.workspaceId)
        const workItemId = typeof body.workItemId === 'string' ? body.workItemId.trim() : ''
        if (!workItemId) fail(400, '缺少接诊单 workItemId')
        const workspace = resolveWorkspace(ctx, workspaceId)
        const result = await deriveQuestionnaireFromTriage(workspace.path, workItemId, body)
        const snapshot = await rebuildPhytoryIndex(workspace.path, workspaceId, { reclaimLeases: false })
        return send(res, 201, { ...result, snapshot })
      }

      // POST /transition — Exit transitions (implement, diagnosing-bugs, wayfinder, grill-with-docs)
      if (req.method === 'POST' && subpath === '/transition') {
        const body = await readJsonBody(req)
        const workspaceId = validateWorkspaceId(body.workspaceId)
        const workItemId = typeof body.workItemId === 'string' ? body.workItemId.trim() : ''
        if (!workItemId) fail(400, '缺少接诊单 workItemId')
        const workspace = resolveWorkspace(ctx, workspaceId)
        const result = await transitionTriageExit(workspace.path, workItemId, body)
        const snapshot = await rebuildPhytoryIndex(workspace.path, workspaceId, { reclaimLeases: false })
        return send(res, 200, { ...result, snapshot })
      }

      fail(404, '未找到对应的接诊接口')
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
      return send(res, 500, { error: '接诊分诊服务处理失败' })
    }
  }

  return { handler }
}

/**
 * Build host dsh tools so `/triage` sessions can invoke the exact same deterministic
 * dedup, classification, out-of-scope memory, and exit transition engine.
 */
export function buildPhytoryTriageTools(ctx) {
  const resolveWorkspacePath = (workspaceId, explicitCwd) => {
    if (typeof workspaceId === 'string' && workspaceId.trim()) {
      const registry = safeService(ctx, 'workspaceRegistry')
      const ws = registry?.get?.(workspaceId.trim())
      if (ws?.path) return ws.path
    }
    if (typeof explicitCwd === 'string' && explicitCwd.trim()) return explicitCwd.trim()
    throw new HostRouteError(400, '缺少有效的 workspaceId 或 workspacePath')
  }

  return [
    {
      name: 'phytory_triage_analyze',
      description: 'Run Step 1-2 /triage deduplication across codebase, active work items, .phytory/out-of-scope/*.md, and out_of_scope decisions, returning dual-domain 3-category classification and recommended 5-state status.',
      parameters: {
        type: 'object',
        properties: {
          workspaceId: { type: 'string' },
          workspacePath: { type: 'string' },
          workItemId: { type: 'string' },
          title: { type: 'string' },
          body: { type: 'string' },
        },
        additionalProperties: false,
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      async execute(args) {
        const wsPath = resolveWorkspacePath(args?.workspaceId, args?.workspacePath)
        const mergedMatchers = getSharedWorkflowHooksRegistry().getTriageMatchers(args?.extraMatchers)
        return runTriageDeduplication(wsPath, { ...(args ?? {}), extraMatchers: mergedMatchers })
      },
    },
    {
      name: 'phytory_triage_finalize',
      description: 'Persist Step 5 /triage state, structured Brief, needs-info Triage Notes, and wontfix out-of-scope concept memory (never writing out-of-scope memory for already-implemented closures).',
      parameters: {
        type: 'object',
        properties: {
          workspaceId: { type: 'string' },
          workspacePath: { type: 'string' },
          workItemId: { type: 'string' },
          category: { type: 'string', enum: [...TRIAGE_CATEGORIES] },
          state: { type: 'string', enum: [...TRIAGE_STATES] },
          wontfixReason: { type: 'string', enum: [...TRIAGE_WONTFIX_REASONS] },
          conceptSlug: { type: 'string' },
          conceptTitle: { type: 'string' },
          existingImplementationRef: { type: 'string' },
          rationale: { type: 'string' },
          verificationSummary: { type: 'string' },
          brief: { type: 'object', additionalProperties: true },
          triageNotes: { type: 'object', additionalProperties: true },
        },
        required: ['workItemId', 'state'],
        additionalProperties: false,
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      async execute(args) {
        const wsPath = resolveWorkspacePath(args?.workspaceId, args?.workspacePath)
        return finalizeTriageItem(wsPath, args.workItemId, args)
      },
    },
    {
      name: 'phytory_triage_transition',
      description: 'Execute a /triage exit transition to implement, diagnosing-bugs, wayfinder, or grill-with-docs while keeping the triage item within the 5-state triage domain.',
      parameters: {
        type: 'object',
        properties: {
          workspaceId: { type: 'string' },
          workspacePath: { type: 'string' },
          workItemId: { type: 'string' },
          target: { type: 'string', enum: [...TRIAGE_EXIT_TARGETS] },
          title: { type: 'string' },
          destination: { type: 'string' },
          initialFogItems: { type: 'array', items: { type: 'string' } },
        },
        required: ['workItemId', 'target'],
        additionalProperties: false,
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      async execute(args) {
        const wsPath = resolveWorkspacePath(args?.workspaceId, args?.workspacePath)
        return transitionTriageExit(wsPath, args.workItemId, args)
      },
    },
  ]
}

export function registerPhytoryTriage(ctx, config = {}) {
  const prefix = phytoryTriageBasePath(config.mountPrefix)
  const { handler } = createPhytoryTriageHandler(ctx, config)
  ctx.effect(() => {
    const unregister = ctx.webServer.register({ kind: 'prefix', path: prefix, handler })
    return () => {
      if (typeof unregister === 'function') unregister()
    }
  }, 'phytory triage inbox, dedup, out-of-scope memory, and exit transition routes')

  const tools = safeService(ctx, 'tools')
  if (tools && typeof tools.register === 'function') {
    const defs = buildPhytoryTriageTools(ctx)
    const mountTools = () => {
      const disposers = defs.map(def => tools.register(def))
      return () => {
        for (const dispose of disposers.reverse()) {
          if (typeof dispose === 'function') dispose()
        }
      }
    }
    if (typeof ctx?.effect === 'function') {
      ctx.effect(mountTools, 'phytory triage tools')
    } else {
      mountTools()
    }
  }
}
