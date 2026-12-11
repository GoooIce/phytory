/**
 * Host HTTP + Fetch routes & dsh tools for `/triage` (`/thoughtdag/api/phytory-triage/*`).
 *
 * Routes all `.phytory/` mutations (HTTP routes AND `dsh` tools) through the shared
 * `phytory-workspace-hub.mjs` so monotonic revisions, `.phytory/runtime/index.sqlite`,
 * and SSE subscribers stay immediately synchronized.
 * Strictly isolated from the append-only human & hypothesis ledgers (ADR-0002).
 */
import {
  TRIAGE_CATEGORIES,
  TRIAGE_EXIT_TARGETS,
  TRIAGE_WONTFIX_REASONS,
} from '../../packages/workbench-protocols/src/phytory-triage-contract.mjs'
import { TRIAGE_STATES } from '../../packages/workbench-protocols/src/phytory-work-contract.mjs'
import {
  createDualTransportHandlers,
  failHostRoute as fail,
  hostJsonResponse,
  safeService,
} from './host-utils.mjs'
import {
  finalizeTriageItem,
  intakeTriageItem,
  runTriageDeduplication,
  transitionTriageExit,
} from './phytory-triage-store.mjs'
import { getOrCreatePhytoryWorkspaceHub } from './phytory-workspace-hub.mjs'

const PHYTORY_TRIAGE_BASE_PATH = '/api/phytory-triage'

function mergeTriageMatchers(workflowHooks, extraMatchers) {
  if (workflowHooks && typeof workflowHooks.getTriageMatchers === 'function') {
    return workflowHooks.getTriageMatchers(extraMatchers)
  }
  return Array.isArray(extraMatchers)
    ? extraMatchers.filter((item) => item && typeof item === 'object')
    : []
}

function buildPhytoryTriageTransportOptions(ctx, config = {}) {
  const hub = getOrCreatePhytoryWorkspaceHub(ctx, config)
  const workflowHooks = config.workflowHooks ?? config.domainRuntime?.workflowHooks ?? null

  const routes = [
    {
      path: '/analyze',
      methods: ['POST'],
      requestBody: 'buffered',
      label: 'phytory triage analyze',
      async handle({ readBody }) {
        const body = await readBody()
        const { workspacePath } = hub.resolveHttpWorkspace(body.workspaceId)
        const mergedMatchers = mergeTriageMatchers(workflowHooks, body.extraMatchers)
        const result = await runTriageDeduplication(workspacePath, {
          ...body,
          extraMatchers: mergedMatchers,
        })
        return {
          ...result,
          domainTriageMatchers: mergedMatchers.filter(m => Boolean(m.packId)),
        }
      },
    },
    {
      path: '/intake',
      methods: ['POST'],
      requestBody: 'buffered',
      label: 'phytory triage intake',
      async handle({ readBody }) {
        const body = await readBody()
        const { workspaceId, workspacePath } = hub.resolveHttpWorkspace(body.workspaceId)
        const { item, analysis } = await intakeTriageItem(workspacePath, body)
        const snapshot = await hub.refreshAndBroadcast(workspaceId, workspacePath, { reclaimLeases: false })
        return hostJsonResponse({ item, analysis, snapshot }, 201)
      },
    },
    {
      path: '/finalize',
      methods: ['POST'],
      requestBody: 'buffered',
      label: 'phytory triage finalize',
      async handle({ readBody }) {
        const body = await readBody()
        const { workspaceId, workspacePath } = hub.resolveHttpWorkspace(body.workspaceId)
        const workItemId = typeof body.workItemId === 'string' ? body.workItemId.trim() : ''
        if (!workItemId) fail(400, '缺少接诊单 workItemId')
        const result = await finalizeTriageItem(workspacePath, workItemId, body)
        const snapshot = await hub.refreshAndBroadcast(workspaceId, workspacePath, { reclaimLeases: false })
        return { ...result, snapshot }
      },
    },
    {
      path: '/transition',
      methods: ['POST'],
      requestBody: 'buffered',
      label: 'phytory triage transition',
      async handle({ readBody }) {
        const body = await readBody()
        const { workspaceId, workspacePath } = hub.resolveHttpWorkspace(body.workspaceId)
        const workItemId = typeof body.workItemId === 'string' ? body.workItemId.trim() : ''
        if (!workItemId) fail(400, '缺少接诊单 workItemId')
        const result = await transitionTriageExit(workspacePath, workItemId, body)
        const snapshot = await hub.refreshAndBroadcast(workspaceId, workspacePath, { reclaimLeases: false })
        return { ...result, snapshot }
      },
    },
  ]

  return {
    hub,
    options: {
      basePath: PHYTORY_TRIAGE_BASE_PATH,
      routes,
      mountPrefix: config.mountPrefix,
      trustedHosts: config.trustedHosts,
      notFoundMessage: '未找到对应的接诊接口',
      onUnexpectedError: () => ({ status: 500, body: { error: '接诊分诊服务处理失败' } }),
      webServerLabel: 'phytory triage inbox, dedup, out-of-scope memory, and exit transition routes',
    },
  }
}

export function createPhytoryTriageHandler(ctx, config = {}) {
  const { options } = buildPhytoryTriageTransportOptions(ctx, config)
  const { nodeHandler, fetchHandler } = createDualTransportHandlers(options)
  return { handler: nodeHandler, fetchHandler }
}

/**
 * Build host dsh tools so `/triage` sessions can invoke the exact same deterministic
 * dedup, classification, out-of-scope memory, and exit transition engine, routing
 * mutations through the shared `.phytory/` workspace hub.
 */
export function buildPhytoryTriageTools(ctx, config = {}) {
  const hub = getOrCreatePhytoryWorkspaceHub(ctx, config)
  const workflowHooks = config.workflowHooks ?? config.domainRuntime?.workflowHooks ?? null
  const resolveTarget = (args, context) => hub.resolveToolWorkspace({
    workspaceId: args?.workspaceId,
    workspacePath: args?.workspacePath,
    cwd: context?.cwd,
    allowUnregisteredPath: true,
    allowPathFallbackOnUnknownId: true,
  })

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
      async execute(args, context) {
        const resolved = resolveTarget(args, context)
        const mergedMatchers = mergeTriageMatchers(workflowHooks, args?.extraMatchers)
        return runTriageDeduplication(resolved.workspacePath, { ...(args ?? {}), extraMatchers: mergedMatchers })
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
      async execute(args, context) {
        const resolved = resolveTarget(args, context)
        const result = await finalizeTriageItem(resolved.workspacePath, args.workItemId, args)
        await hub.refreshAndBroadcast(resolved.workspaceId, resolved.workspacePath, { reclaimLeases: false })
        return result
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
      async execute(args, context) {
        const resolved = resolveTarget(args, context)
        const result = await transitionTriageExit(resolved.workspacePath, args.workItemId, args)
        await hub.refreshAndBroadcast(resolved.workspaceId, resolved.workspacePath, { reclaimLeases: false })
        return result
      },
    },
  ]
}

export function registerPhytoryTriage(ctx, config = {}) {
  const { hub, options } = buildPhytoryTriageTransportOptions(ctx, config)
  const disposers = []
  const mounted = hub.mountRouteModule(options)
  disposers.push(mounted.dispose)

  const tools = safeService(ctx, 'tools')
  if (tools && typeof tools.register === 'function') {
    const defs = buildPhytoryTriageTools(ctx, config)
    const mountTools = () => {
      const toolDisposers = defs.map(def => tools.register(def))
      return () => {
        for (const dispose of toolDisposers.reverse()) {
          if (typeof dispose === 'function') dispose()
        }
      }
    }
    disposers.push(
      typeof ctx?.effect === 'function' ? ctx.effect(mountTools, 'phytory triage tools') : mountTools(),
    )
  }

  return () => {
    for (const dispose of disposers.reverse()) {
      if (typeof dispose === 'function') dispose()
    }
  }
}
