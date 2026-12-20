/**
 * Host `dsh` Visual Guidance Tools & Read-Policy / Clear Routes for Bidirectional
 * Screen Ink Overlay (ADR-0040 §4 / ADR-0041 / #313).
 *
 * Mounts:
 *   - Read-only Model -> User visual guidance tools (`screen_ink_annotate`, `screen_ink_clear`)
 *     supporting all 5 primitives (`highlight_box`, `circle`, `arrow`, `spotlight_dim`, `short_label`),
 *     with automatic clear + hide on turn end, turn cancel, new turn start, agent disposal,
 *     TTL expiry, or global emergency stop.
 *   - Dual-transport routes at `/thoughtdag/api/screen-ink/*`:
 *       - `GET  /state`              current model annotation state
 *       - `POST /clear`              clear active overlay immediately
 *       - `POST /snapshot/authorize` ADR-0041 `ReadPolicyHook` gate for composite snapshots
 */
import {
  DEFAULT_READ_POLICY_HOOK,
  evaluateReadPolicy,
} from '../../packages/workbench-protocols/src/local-data-policy-seams.mjs'
import {
  SCREEN_INK_ANNOTATE_TOOL_NAME,
  SCREEN_INK_CLEAR_TOOL_NAME,
  SCREEN_INK_DEFAULT_TTL_MS,
  SCREEN_INK_PRIMITIVE_KINDS,
  SCREEN_INK_SEMANTIC_COLORS,
  normalizeScreenInkAnnotationBatch,
} from '../../packages/workbench-protocols/src/screen-ink-contract.mjs'
import {
  failHostRoute,
  hostJsonResponse,
  mountDualTransportRoutes,
  safeService,
} from './host-utils.mjs'

function defaultDispatchOverlay(command) {
  if (process.connected && typeof process.send === 'function') {
    try {
      process.send({ type: 'screen-ink-command', command })
    } catch {
      /* ignore transient parent IPC disconnect */
    }
  }
}

export function buildScreenInkAnnotateTool(controller) {
  return {
    name: SCREEN_INK_ANNOTATE_TOOL_NAME,
    description: [
      'Draw non-blocking, click-through visual guidance overlays on the user\'s screen (Model -> User Screen Ink).',
      'Supports 5 primitives: highlight_box, circle, arrow, spotlight_dim, and short_label in normalized (0..1),',
      'window-relative, display-relative, or screen coordinates across multi-monitor HiDPI displays.',
      'Overlays remain strictly click-through and automatically clear on turn end, turn cancel, new turn, TTL expiry, or emergency stop.',
    ].join(' '),
    parameters: {
      type: 'object',
      properties: {
        primitives: {
          type: 'array',
          description: 'Declarative Screen Ink primitives to render on the click-through overlay.',
          items: {
            type: 'object',
            properties: {
              kind: { type: 'string', enum: [...SCREEN_INK_PRIMITIVE_KINDS] },
              x: { type: 'number' },
              y: { type: 'number' },
              width: { type: 'number' },
              height: { type: 'number' },
              cx: { type: 'number' },
              cy: { type: 'number' },
              r: { type: 'number' },
              rx: { type: 'number' },
              ry: { type: 'number' },
              fromX: { type: 'number' },
              fromY: { type: 'number' },
              toX: { type: 'number' },
              toY: { type: 'number' },
              opacity: { type: 'number' },
              text: { type: 'string' },
              label: { type: 'string' },
              color: { type: 'string', enum: [...SCREEN_INK_SEMANTIC_COLORS] },
              strokeWidth: { type: 'number' },
            },
            required: ['kind'],
            additionalProperties: false,
          },
        },
        displayId: {
          type: 'string',
          description: 'Optional target display identifier for multi-monitor setups.',
        },
        coordinateSpace: {
          type: 'string',
          enum: ['normalized', 'window', 'display', 'screen'],
          description: 'Coordinate space for primitives (default: normalized 0..1).',
        },
        windowBounds: {
          type: 'object',
          properties: {
            x: { type: 'number' },
            y: { type: 'number' },
            width: { type: 'number' },
            height: { type: 'number' },
          },
          required: ['x', 'y', 'width', 'height'],
          additionalProperties: false,
        },
        ttlMs: {
          type: 'integer',
          description: `Auto-clear lifetime in milliseconds (default ${SCREEN_INK_DEFAULT_TTL_MS}).`,
        },
      },
      required: ['primitives'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const sessionId = exec?.agent?.session?.id ?? exec?.sessionId ?? null
      const turnId = exec?.turnId ?? null
      return controller.annotate({
        ...(args && typeof args === 'object' ? args : {}),
        ...(sessionId ? { sessionId } : {}),
        ...(turnId ? { turnId } : {}),
      })
    },
  }
}

export function buildScreenInkClearTool(controller) {
  return {
    name: SCREEN_INK_CLEAR_TOOL_NAME,
    description: 'Immediately clear and hide any active Screen Ink visual guidance annotations.',
    parameters: {
      type: 'object',
      properties: {
        reason: {
          type: 'string',
          description: 'Optional short reason for clearing annotations.',
        },
      },
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const sessionId = exec?.agent?.session?.id ?? exec?.sessionId ?? null
      const reason = typeof args?.reason === 'string' && args.reason.trim()
        ? args.reason.trim()
        : 'agent-clear'
      return controller.clear({ reason, ...(sessionId ? { sessionId } : {}) })
    },
  }
}

export function registerScreenInkHost(ctx, config = {}) {
  const safeMode = Boolean(config?.safeMode)
  const nowFn = typeof config?.nowFn === 'function' ? config.nowFn : () => Date.now()
  const dispatchOverlay = typeof config?.dispatchOverlay === 'function'
    ? config.dispatchOverlay
    : defaultDispatchOverlay
  const readPolicyHook = config?.readPolicyHook
    ?? config?.policySeams?.readPolicy
    ?? DEFAULT_READ_POLICY_HOOK

  let enabled = !safeMode && Boolean(
    config?.experimentalDesktopCapabilitiesEnabled
    ?? config?.desktopCapabilities?.experimentalDesktopCapabilitiesEnabled
    ?? false,
  )
  let activeBatch = null
  let ttlTimer = null
  let toolDisposers = []
  const disposers = []

  const clearTtlTimer = () => {
    if (ttlTimer !== null) {
      clearTimeout(ttlTimer)
      ttlTimer = null
    }
  }

  const clear = ({ reason = 'clear', sessionId = null } = {}) => {
    if (sessionId && activeBatch?.sessionId && activeBatch.sessionId !== sessionId) {
      return { ok: true, cleared: false }
    }
    clearTtlTimer()
    const hadActive = activeBatch !== null
    activeBatch = null
    dispatchOverlay({
      action: 'clear',
      reason,
      ...(sessionId ? { sessionId } : {}),
    })
    return { ok: true, cleared: hadActive, reason }
  }

  const annotate = (rawArgs = {}) => {
    if (safeMode) {
      return { ok: false, error: 'Screen Ink annotations are disabled in Safe Mode' }
    }
    if (!enabled) {
      return { ok: false, error: 'Screen Ink annotations require Experimental Desktop Capabilities to be enabled' }
    }
    const batch = normalizeScreenInkAnnotationBatch(rawArgs, { now: nowFn() })
    if (batch.primitives.length === 0) {
      return { ok: false, error: 'At least one valid Screen Ink primitive is required' }
    }
    clearTtlTimer()
    activeBatch = batch

    const effectiveTtlMs = typeof rawArgs?.ttlMs === 'number' && rawArgs.ttlMs > 0 && rawArgs.ttlMs < 1000
      ? Math.max(10, Math.trunc(rawArgs.ttlMs))
      : batch.ttlMs

    dispatchOverlay({
      action: 'annotate',
      sessionId: batch.sessionId,
      turnId: batch.turnId,
      displayId: batch.displayId,
      coordinateSpace: batch.coordinateSpace,
      ...(batch.windowBounds ? { windowBounds: batch.windowBounds } : {}),
      ttlMs: effectiveTtlMs,
      primitives: batch.primitives,
    })

    ttlTimer = setTimeout(() => {
      ttlTimer = null
      if (activeBatch === batch) {
        clear({ reason: 'ttl-expired', sessionId: batch.sessionId })
      }
    }, effectiveTtlMs)
    ttlTimer.unref?.()

    return {
      ok: true,
      primitiveCount: batch.primitives.length,
      ttlMs: effectiveTtlMs,
      sessionId: batch.sessionId,
    }
  }

  const withdrawTools = () => {
    const active = toolDisposers
    toolDisposers = []
    for (const dispose of active.reverse()) {
      try {
        if (typeof dispose === 'function') dispose()
      } catch {
        /* ignore tool teardown errors */
      }
    }
  }

  const tools = safeService(ctx, 'tools')
  const syncTools = () => {
    const shouldExpose = !safeMode && enabled
    if (!shouldExpose) {
      withdrawTools()
      return
    }
    if (toolDisposers.length > 0) return
    if (!tools || typeof tools.register !== 'function') return
    toolDisposers = [
      tools.register(buildScreenInkAnnotateTool(controller)),
      tools.register(buildScreenInkClearTool(controller)),
    ]
  }

  const setEnabled = (nextEnabled) => {
    const normalized = !safeMode && Boolean(nextEnabled)
    const changed = normalized !== enabled
    enabled = normalized
    if (!enabled) {
      clear({ reason: 'experimental-disabled' })
    }
    syncTools()
    return { ok: true, enabled, changed }
  }

  const controller = {
    getState: () => ({
      enabled,
      active: activeBatch !== null,
      batch: activeBatch,
    }),
    setEnabled,
    annotate,
    clear,
  }

  // Register Agent visual guidance tools ONLY when experimentalDesktopCapabilitiesEnabled is active (skipped in Safe Mode)
  syncTools()
  disposers.push(withdrawTools)

  // Deterministic auto-clear lifecycle hooks on session turn transitions & agent disposal
  if (typeof ctx?.on === 'function') {
    const offSession = ctx.on('session/event', (session, event) => {
      if (!activeBatch) return
      const sid = typeof session?.id === 'string' ? session.id.trim() : null
      const eventType = typeof event?.type === 'string' ? event.type : ''
      if (eventType === 'turn/end') {
        clear({ reason: 'turn-end', sessionId: sid })
      } else if (eventType === 'turn/cancelled') {
        clear({ reason: 'turn-cancelled', sessionId: sid })
      } else if (eventType === 'turn/start' || eventType === 'user/message') {
        clear({ reason: 'new-turn', sessionId: sid })
      }
    })
    if (typeof offSession === 'function') disposers.push(offSession)

    const offDisposed = ctx.on('agent/disposed', (payload) => {
      if (!activeBatch) return
      const sid = typeof payload?.agent?.id === 'string' ? payload.agent.id.trim() : null
      clear({ reason: 'agent-disposed', sessionId: sid })
    })
    if (typeof offDisposed === 'function') disposers.push(offDisposed)
  }

  // Dual-transport HTTP routes for status, emergency clear, and ADR-0041 ReadPolicyHook check
  const routes = [
    {
      path: '/state',
      methods: ['GET'],
      label: 'workbench screen-ink state',
      handle: async () => controller.getState(),
    },
    {
      path: '/config',
      methods: ['POST'],
      label: 'workbench screen-ink config',
      handle: async ({ readBody }) => {
        const body = await readBody({
          allowedFields: ['enabled', 'experimentalDesktopCapabilitiesEnabled'],
        })
        const rawFlag = Object.hasOwn(body, 'experimentalDesktopCapabilitiesEnabled')
          ? body.experimentalDesktopCapabilitiesEnabled
          : body?.enabled
        if (typeof rawFlag !== 'boolean') {
          failHostRoute(400, 'boolean enabled or experimentalDesktopCapabilitiesEnabled is required')
        }
        return setEnabled(rawFlag)
      },
    },
    {
      path: '/clear',
      methods: ['POST'],
      label: 'workbench screen-ink clear',
      handle: async ({ readBody }) => {
        const body = await readBody({ allowedFields: ['reason', 'sessionId'] })
        const reason = typeof body?.reason === 'string' && body.reason.trim()
          ? body.reason.trim()
          : 'http-clear'
        const sessionId = typeof body?.sessionId === 'string' && body.sessionId.trim()
          ? body.sessionId.trim()
          : null
        return clear({ reason, sessionId })
      },
    },
    {
      path: '/snapshot/authorize',
      methods: ['POST'],
      label: 'workbench screen-ink snapshot read policy',
      handle: async ({ readBody }) => {
        const body = await readBody({
          allowedFields: ['snapshotId', 'sessionId', 'source', 'apps', 'displayId', 'capturedAt', 'strokeCount'],
        })
        const snapshotId = typeof body?.snapshotId === 'string' && body.snapshotId.trim()
          ? body.snapshotId.trim()
          : ''
        if (!snapshotId) {
          failHostRoute(400, 'snapshotId is required')
        }
        const apps = Array.isArray(body?.apps)
          ? body.apps.filter((a) => typeof a === 'string' && a.trim()).map((a) => a.trim())
          : []
        const strokeCount = typeof body?.strokeCount === 'number' && Number.isFinite(body.strokeCount) && body.strokeCount >= 0
          ? Math.trunc(body.strokeCount)
          : undefined
        const verdict = await evaluateReadPolicy(readPolicyHook, {
          sourceKind: 'screen-ink-snapshot',
          tool: 'screen_ink_snapshot',
          resourceId: snapshotId,
          ...(typeof body?.sessionId === 'string' && body.sessionId.trim() ? { sessionId: body.sessionId.trim() } : {}),
          ...(typeof body?.displayId === 'string' && body.displayId.trim() ? { displayId: body.displayId.trim() } : {}),
          ...(typeof body?.capturedAt === 'string' && body.capturedAt.trim() ? { capturedAt: body.capturedAt.trim() } : {}),
          ...(strokeCount !== undefined ? { strokeCount } : {}),
          apps,
        })
        if (verdict.decision !== 'allow') {
          const reason = verdict.reason ?? 'read_policy_denied'
          return hostJsonResponse({
            ok: false,
            allowed: false,
            decision: verdict.decision,
            reason,
            ...(verdict.policyId ? { policyId: verdict.policyId } : {}),
          }, 403)
        }
        return {
          ok: true,
          allowed: true,
          decision: 'allow',
          snapshotId,
          ...(verdict.policyId ? { policyId: verdict.policyId } : {}),
        }
      },
    },
  ]

  const disposeRoutes = mountDualTransportRoutes(ctx, {
    basePath: '/api/screen-ink',
    webServerKind: 'prefix',
    webServerLabel: 'workbench screen-ink host',
    routes,
    mountPrefix: config?.mountPrefix,
    trustedHosts: config?.trustedHosts,
  })
  if (typeof disposeRoutes === 'function') disposers.push(disposeRoutes)

  const dispose = () => {
    clearTtlTimer()
    for (const d of disposers.reverse()) {
      try { d() } catch { /* ignore */ }
    }
  }

  if (typeof ctx?.effect === 'function') {
    ctx.effect(() => dispose, 'workbench screen-ink host lifecycle')
  }

  return {
    controller,
    dispose,
  }
}
