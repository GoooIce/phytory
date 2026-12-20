/**
 * Unified Host Pre-Turn Router: Silent Local Magpie Exploration Stage
 * `<turn_ui_hint>` Routing, unbound session artifact sandbox provisioning,
 * and HTTP routes (`POST /thoughtdag/api/domain-skills/mount`,
 * `GET /thoughtdag/api/domain-skills/models`) (ADR-0034 / ADR-0037 / ADR-0043).
 *
 * Strict invariants:
 *   - Pre-turn dynamic skill scanning, multi-stage filtering, explicit `/<skill>`
 *     pre-loading, and `<skill_content>` / `skill-invocation` injection are retired;
 *     regular `/<skill>` and on-demand skill loading belong exclusively to native
 *     `@deepseek-ai/dsh-tool-skill`. Never calls `ctx.skills`.
 *   - Turn UI routing (`<turn_ui_hint>`) runs silently ONLY when a local Magpie
 *     fast decision model is available (`strategy: 'magpie_only'`). Zero fallback
 *     calls to `ctx.llm`, and retired `customEndpoint` / `fallbackModelOverride`
 *     overrides are ignored.
 *   - When local Magpie is unavailable (or on greetings / methodology `/<skill>`
 *     commands), skips in 0ms with zero external calls while still provisioning
 *     unbound session / uninitialized external workspace artifact sandboxes and
 *     preserving backward-compatible response shape (`mountedSkills: []`, `phase: 'skipped'`).
 */
import { createHash, randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import {
  DYNAMIC_SKILL_MODELS_PATH,
  DYNAMIC_SKILL_MOUNT_PATH,
  DYNAMIC_SKILL_TOTAL_TIMEOUT_MS,
  extractExplicitSlashSkillNames,
  isGreetingOrUltraShortAck,
} from '../../packages/workbench-protocols/src/dynamic-skill-mounting-contract.mjs'
import {
  buildSessionArtifactScopeId,
  parseSessionArtifactScopeId,
} from '../../packages/workbench-protocols/src/generative-artifact-contract.mjs'
import { getPhytorySkillMetadata } from '../../packages/workbench-protocols/src/phytory-skills-catalog.mjs'
import {
  TURN_UI_HINT_SOURCE_KIND,
  TURN_UI_ROUTING_MAX_INPUT_BYTES,
  TURN_UI_ROUTING_TIMEOUT_MS,
  buildTurnUiDecisionsRequest,
  normalizeActiveStageViews,
  parseTurnUiDecisionResponse,
  renderTurnUiHint,
} from '../../packages/workbench-protocols/src/turn-ui-routing-contract.mjs'
import {
  createDecisionBudget,
  createDualDriverDecisionClient,
  sanitizeReasonCode,
} from './dual-driver-decision.mjs'
import {
  createDualTransportHandlers,
  failHostRoute as fail,
  isPlainObject,
  mountDualTransportRoutes,
  resolveWorkspaceCwd,
  safeService,
} from './host-utils.mjs'
import { isPhytoryInitialized } from './phytory-store.mjs'

export {
  DYNAMIC_SKILL_MODELS_PATH,
  DYNAMIC_SKILL_MOUNT_PATH,
  TURN_UI_HINT_SOURCE_KIND,
  TURN_UI_ROUTING_TIMEOUT_MS,
}

const MAX_REQUEST_BODY_BYTES = 64 * 1024
const DEFAULT_STAGING_TTL_MS = 120_000
const DEFAULT_MAX_STAGED_ENTRIES = 512
const DEFAULT_MAX_CONCURRENT = 8
const DEFAULT_MAX_OUTPUT_TOKENS = 384

const EMPTY_TURN_UI_OUTCOME = Object.freeze({
  turnUiHint: null,
  renderedTurnUiHint: null,
})

function toPositiveInt(value, fallback, max = Number.MAX_SAFE_INTEGER) {
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed <= 0) return fallback
  return Math.min(parsed, max)
}

function deepFreeze(obj) {
  if (!obj || typeof obj !== 'object') return obj
  Object.freeze(obj)
  for (const val of Object.values(obj)) {
    if (val && typeof val === 'object' && !Object.isFrozen(val)) {
      deepFreeze(val)
    }
  }
  return obj
}

function defaultCreateUserMessage(input) {
  return deepFreeze(structuredClone({
    ...input,
    role: 'user',
    id: randomUUID(),
  }))
}

function hashPrompt(prompt) {
  const normalized = typeof prompt === 'string' ? prompt.trim() : ''
  return createHash('sha256').update(normalized, 'utf8').digest('hex')
}

function extractTextFromUserMessages(userMessages) {
  const parts = []
  for (const msg of userMessages) {
    const content = msg?.content
    if (typeof content === 'string') {
      if (content.trim()) parts.push(content)
      continue
    }
    if (Array.isArray(content)) {
      for (const block of content) {
        if (block && block.type === 'text' && typeof block.text === 'string') {
          parts.push(block.text)
        }
      }
    }
  }
  return parts.join('\n').trim()
}

function resolveAgentPreset(ctx, agent) {
  if (!agent || typeof agent !== 'object') return null
  if (typeof agent.agentPreset === 'string' && agent.agentPreset.trim()) {
    return agent.agentPreset.trim()
  }
  if (typeof agent.session?.preset === 'string' && agent.session.preset.trim()) {
    return agent.session.preset.trim()
  }
  const agentPresets = safeService(ctx, 'agentPresets') ?? safeService(ctx?.root, 'agentPresets')
  if (agentPresets && typeof agentPresets.composedPreset === 'function' && (agent.ctx ?? agent)) {
    try {
      const composed = agentPresets.composedPreset(agent.ctx ?? agent)
      if (typeof composed === 'string' && composed.trim()) return composed.trim()
    } catch { /* ignore */ }
  }
  const sessionProjections = safeService(ctx, 'sessionProjections') ?? safeService(ctx?.root, 'sessionProjections')
  if (sessionProjections && typeof sessionProjections.stateOf === 'function' && agent.session) {
    try {
      const projected = sessionProjections.stateOf(agent.session, 'agentPreset')
      if (typeof projected === 'string' && projected.trim()) return projected.trim()
    } catch { /* ignore */ }
  }
  return null
}

function resolveBoundWorkspaceId(ctx, { workspaceId = null, sessionId = null } = {}) {
  if (typeof workspaceId === 'string' && workspaceId.trim()) {
    return workspaceId.trim()
  }
  if (!sessionId) return null
  const sessions = safeService(ctx, 'sessions')
  const sessionProjections = safeService(ctx, 'sessionProjections') ?? safeService(ctx?.root, 'sessionProjections')
  const session = typeof sessions?.get === 'function' ? sessions.get(sessionId) : null
  if (session && typeof session.workspaceId === 'string' && session.workspaceId.trim()) {
    return session.workspaceId.trim()
  }
  if (session && typeof sessionProjections?.stateOf === 'function') {
    try {
      const projected = sessionProjections.stateOf(session, 'workspaceId')
      if (typeof projected === 'string' && projected.trim()) {
        return projected.trim()
      }
    } catch {
      /* fail open */
    }
  }
  return null
}

// --- One-shot bounded staging store for pre-routed `<turn_ui_hint>` turns ---

function createStagingStore({ ttlMs = DEFAULT_STAGING_TTL_MS, maxEntries = DEFAULT_MAX_STAGED_ENTRIES } = {}) {
  const entries = new Map()

  function prune(now = Date.now()) {
    for (const [token, rec] of entries.entries()) {
      if (rec.expiresAt <= now) entries.delete(token)
    }
    while (entries.size > maxEntries) {
      const oldestKey = entries.keys().next().value
      if (oldestKey === undefined) break
      entries.delete(oldestKey)
    }
  }

  function matchFromPool(pool, { sessionId, turnKey, promptHash }) {
    if (pool.length === 0) return null
    let matched = null
    if (sessionId && turnKey) {
      matched = pool.find((rec) => rec.sessionId === sessionId && rec.turnKey === turnKey) ?? null
    }
    if (!matched && turnKey) {
      matched = pool.find((rec) => rec.sessionId === null && rec.turnKey === turnKey) ?? null
    }
    if (!matched && sessionId) {
      matched = pool.find((rec) => (
        rec.sessionId === sessionId
        && rec.promptHash === promptHash
        && (rec.turnKey === null || !turnKey || rec.turnKey === turnKey)
      )) ?? null
    }
    if (!matched) {
      matched = pool.find((rec) => (
        rec.sessionId === null
        && rec.promptHash === promptHash
        && (rec.turnKey === null || !turnKey || rec.turnKey === turnKey)
      )) ?? null
    }
    return matched
  }

  return {
    size: () => entries.size,
    stage({ presetId, sessionId, turnKey, promptHash, renderedTurnUiHint = null, result }) {
      const now = Date.now()
      prune(now)
      const token = randomUUID()
      const record = {
        token,
        presetId: presetId || 'standard',
        sessionId: sessionId || null,
        turnKey: turnKey || null,
        promptHash,
        renderedTurnUiHint: typeof renderedTurnUiHint === 'string' && renderedTurnUiHint ? renderedTurnUiHint : null,
        result,
        createdAt: now,
        expiresAt: now + ttlMs,
      }
      entries.set(token, record)
      return token
    },
    consume({ presetId = null, sessionId = null, turnKey = null, promptText = '' }) {
      const now = Date.now()
      prune(now)
      const allValues = [...entries.values()]
      if (allValues.length === 0) return null

      const promptHash = hashPrompt(promptText)
      const scopedPool = presetId
        ? allValues.filter((rec) => rec.presetId === presetId)
        : allValues
      let matched = matchFromPool(scopedPool, { sessionId, turnKey, promptHash })
      if (!matched && presetId && (sessionId || turnKey)) {
        matched = matchFromPool(allValues, { sessionId, turnKey, promptHash })
      }
      if (!matched) return null
      entries.delete(matched.token)
      return matched
    },
    clear() {
      entries.clear()
    },
  }
}

// --- Unified Host Pre-Turn Router Service Factory ---

export function createDynamicSkillMountingService(ctx, config = {}) {
  const totalTimeoutMs = toPositiveInt(config.totalTimeoutMs, DYNAMIC_SKILL_TOTAL_TIMEOUT_MS, 60_000)
  const turnUiTimeoutMs = toPositiveInt(
    config.turnUiTimeoutMs,
    TURN_UI_ROUTING_TIMEOUT_MS,
    TURN_UI_ROUTING_TIMEOUT_MS,
  )
  const turnUiEnabled = config.enableTurnUiRouting !== false
  const maxConcurrent = toPositiveInt(config.maxConcurrent, DEFAULT_MAX_CONCURRENT, 32)
  const maxOutputTokens = toPositiveInt(config.maxOutputTokens, DEFAULT_MAX_OUTPUT_TOKENS, 1024)
  const stagingTtlMs = toPositiveInt(config.stagingTtlMs, DEFAULT_STAGING_TTL_MS, 600_000)
  const discoveryTimeoutMs = toPositiveInt(config.discoveryTimeoutMs, Math.min(2000, turnUiTimeoutMs), 60_000)
  const renderTurnUiHintFn = typeof config.renderTurnUiHint === 'function'
    ? config.renderTurnUiHint
    : renderTurnUiHint
  const createUserMessageFn = typeof config.createUserMessage === 'function'
    ? config.createUserMessage
    : defaultCreateUserMessage

  const decisionClient = config.decisionClient ?? createDualDriverDecisionClient(ctx, {
    maxInputBytes: TURN_UI_ROUTING_MAX_INPUT_BYTES,
    maxOutputTokens,
    timeoutMs: Math.min(turnUiTimeoutMs, totalTimeoutMs),
    callTimeoutMs: Math.min(turnUiTimeoutMs, totalTimeoutMs),
    discoveryTimeoutMs,
    maxConcurrent,
    concurrencyPolicy: 'queue',
    fetch: config.fetch,
    resolveMagpieProfile: config.resolveMagpieProfile,
    provider: config.provider,
    model: config.model,
  })

  const stagingStore = createStagingStore({
    ttlMs: stagingTtlMs,
    maxEntries: DEFAULT_MAX_STAGED_ENTRIES,
  })

  async function ensureUnboundSessionSandboxRoot(sessionId) {
    if (typeof sessionId !== 'string' || !sessionId.trim()) return null
    const scopeId = buildSessionArtifactScopeId(sessionId)
    const parsed = parseSessionArtifactScopeId(scopeId)
    if (!parsed) return null

    if (typeof config.generativeArtifactsService?.ensureSessionSandboxRoot === 'function') {
      try {
        const ensured = await config.generativeArtifactsService.ensureSessionSandboxRoot(parsed.sessionId)
        if (ensured && typeof ensured.sandboxRoot === 'string' && ensured.sandboxRoot.trim()) {
          return ensured.sandboxRoot.trim()
        }
      } catch {
        /* fall through */
      }
    }

    if (typeof config.generativeArtifactsService?.resolveScopeRoot === 'function') {
      try {
        const root = await config.generativeArtifactsService.resolveScopeRoot(scopeId, { createIfSession: true })
        if (typeof root === 'string' && root.trim()) {
          await mkdir(join(root.trim(), '.phytory', 'artifacts'), { recursive: true })
          return root.trim()
        }
      } catch {
        /* fall through */
      }
    }

    if (typeof config.stateDir === 'string' && config.stateDir.trim()) {
      try {
        const sandboxRoot = join(
          resolve(config.stateDir.trim()),
          'generative-session-sandboxes',
          parsed.sessionId,
        )
        await mkdir(join(sandboxRoot, '.phytory', 'artifacts'), { recursive: true, mode: 0o700 })
        return sandboxRoot
      } catch {
        return null
      }
    }

    return null
  }

  async function resolveBoundWorkspacePath(workspaceId) {
    if (typeof workspaceId !== 'string' || !workspaceId.trim()) return null
    const cleanId = workspaceId.trim()
    const registry = safeService(ctx, 'workspaceRegistry')
    const ws = typeof registry?.get === 'function' ? registry.get(cleanId) : null
    if (ws && typeof ws.path === 'string' && ws.path.trim()) {
      return resolve(ws.path.trim())
    }
    if (typeof config.generativeArtifactsService?.resolveScopeRoot === 'function') {
      try {
        const resolvedRoot = await config.generativeArtifactsService.resolveScopeRoot(cleanId, { createIfSession: false })
        if (typeof resolvedRoot === 'string' && resolvedRoot.trim()) {
          return resolve(resolvedRoot.trim())
        }
      } catch {
        /* fall through */
      }
    }
    const cwd = resolveWorkspaceCwd(ctx, { workspaceId: cleanId, fallbackToProcessCwd: false })
    return typeof cwd === 'string' && cwd.trim() ? resolve(cwd.trim()) : null
  }

  async function prepareTurnUiContext(request = {}, sessionId = null) {
    const normalizedStageViews = normalizeActiveStageViews(request.activeStageViews, {
      focusedStageViewId: request.focusedStageViewId,
      citedStageViewId: request.citedStageViewId,
    })
    const focusedStageViewId = normalizedStageViews.find((v) => v.focused)?.viewId ?? null
    const citedStageViewId = normalizedStageViews.find((v) => v.cited)?.viewId ?? null
    const boundWorkspaceId = resolveBoundWorkspaceId(ctx, {
      workspaceId: request.workspaceId ?? null,
      sessionId,
    })
    const boundWorkspacePath = boundWorkspaceId
      ? await resolveBoundWorkspacePath(boundWorkspaceId)
      : null
    const requiresSessionSandbox = Boolean(
      sessionId
      && (!boundWorkspaceId || (boundWorkspacePath && !isPhytoryInitialized(boundWorkspacePath))),
    )
    const sessionSandboxRoot = requiresSessionSandbox
      ? await ensureUnboundSessionSandboxRoot(sessionId)
      : null

    return {
      normalizedStageViews,
      focusedStageViewId,
      citedStageViewId,
      boundWorkspaceId,
      sessionSandboxRoot,
    }
  }

  async function isLocalMagpieAvailable() {
    if (typeof decisionClient?.resolveMagpieProfile !== 'function') {
      return true
    }
    try {
      const profile = await decisionClient.resolveMagpieProfile()
      return Boolean(profile)
    } catch {
      return false
    }
  }

  function resolveTurnUiOutcome(turnUiRes, turnUiContext) {
    if (!turnUiRes || !turnUiRes.ok || turnUiRes.driver !== 'decisions' || !turnUiRes.value) {
      return EMPTY_TURN_UI_OUTCOME
    }
    const decision = turnUiRes.value
    const normalizedStageViews = turnUiContext?.normalizedStageViews ?? []
    const matchedView = decision.target?.mode === 'edit'
      ? (normalizedStageViews.find((v) => v.viewId === decision.target.viewId) ?? null)
      : null
    let rendered = null
    try {
      const text = renderTurnUiHintFn(
        decision,
        matchedView,
        turnUiContext?.sessionSandboxRoot
          ? { sessionSandboxRoot: turnUiContext.sessionSandboxRoot }
          : undefined,
      )
      rendered = typeof text === 'string' && text.trim() ? text : null
    } catch {
      rendered = null
    }
    return {
      turnUiHint: decision,
      renderedTurnUiHint: rendered,
    }
  }

  async function runMagpieTurnUiRouting({ prompt, turnUiContext, decisionModel, parentSignal }) {
    const effectiveBudgetMs = Math.min(turnUiTimeoutMs, totalTimeoutMs, TURN_UI_ROUTING_TIMEOUT_MS)
    if (effectiveBudgetMs <= 0) {
      return {
        driver: 'local',
        reasonCode: 'turn_ui_disabled',
        forceZeroDuration: true,
        didAttemptMagpie: false,
        turnUiOutcome: EMPTY_TURN_UI_OUTCOME,
      }
    }

    const turnUiBudget = createDecisionBudget(effectiveBudgetMs, parentSignal)
    try {
      const budgetMs = turnUiBudget.remainingMs()
      if (turnUiBudget.signal.aborted || budgetMs <= 0) {
        return {
          driver: 'fallback',
          reasonCode: 'timeout',
          forceZeroDuration: false,
          didAttemptMagpie: true,
          turnUiOutcome: EMPTY_TURN_UI_OUTCOME,
        }
      }

      const normalizedStageViews = turnUiContext?.normalizedStageViews ?? []
      const focusedStageViewId = turnUiContext?.focusedStageViewId ?? null
      const citedStageViewId = turnUiContext?.citedStageViewId ?? null

      // Local Magpie `/v1/decisions` only: never pass `customEndpoint`, `fallbackModelOverride`,
      // `systemone`, or `llm` fallback specs.
      const turnUiRes = await decisionClient.decide({
        strategy: 'magpie_only',
        ...(decisionModel ? { decisionModel } : {}),
        totalTimeoutMs: budgetMs,
        callTimeoutMs: budgetMs,
        maxInputBytes: TURN_UI_ROUTING_MAX_INPUT_BYTES,
        maxOutputTokens,
        signal: turnUiBudget.signal,
        decisions: {
          buildRequest: ({ model, maxInputBytes }) => buildTurnUiDecisionsRequest({
            model,
            prompt,
            activeStageViews: normalizedStageViews,
            focusedStageViewId,
            citedStageViewId,
            maxInputBytes,
          }),
          validate: (payload) => parseTurnUiDecisionResponse(payload, normalizedStageViews),
        },
      })

      const turnUiOutcome = resolveTurnUiOutcome(turnUiRes, turnUiContext)
      const succeeded = Boolean(turnUiRes?.ok && turnUiRes.driver === 'decisions')
      return {
        driver: succeeded ? 'decisions' : 'fallback',
        reasonCode: succeeded
          ? 'ok'
          : sanitizeReasonCode(turnUiRes?.reason_code, 'magpie_unavailable'),
        forceZeroDuration: false,
        didAttemptMagpie: true,
        turnUiOutcome,
      }
    } catch {
      return {
        driver: 'fallback',
        reasonCode: turnUiBudget.isTimedOut() ? 'timeout' : 'internal_error',
        forceZeroDuration: false,
        didAttemptMagpie: true,
        turnUiOutcome: EMPTY_TURN_UI_OUTCOME,
      }
    } finally {
      turnUiBudget.dispose()
    }
  }

  async function finalizeOutcome({
    agentPreset,
    routeKind,
    driver,
    reasonCode,
    turnUiHint = null,
    renderedTurnUiHint = null,
    startedAt,
    forceZeroDuration = false,
    didAttemptMagpie = false,
    sessionId = null,
    turnKey = null,
    prompt = '',
    stage = true,
  }) {
    const decisionDurationMs = forceZeroDuration
      ? 0
      : Math.max(0, Date.now() - startedAt)
    const safeReason = sanitizeReasonCode(reasonCode, 'unknown')

    const result = {
      ok: true,
      phase: 'skipped',
      routeKind,
      agentPreset,
      mountedSkills: [],
      decisionDurationMs,
      reasonCode: safeReason,
      driver,
      ...(turnUiHint ? { turnUiHint } : {}),
    }

    let injectionToken
    if (stage && (renderedTurnUiHint || didAttemptMagpie)) {
      injectionToken = stagingStore.stage({
        presetId: agentPreset,
        sessionId,
        turnKey,
        promptHash: hashPrompt(prompt),
        renderedTurnUiHint,
        result,
      })
    }

    const publicResult = injectionToken ? { ...result, injectionToken } : result

    return {
      result: publicResult,
      renderedTurnUiHint,
      turnUiHint,
    }
  }

  async function evaluatePreTurnRouting({
    request,
    prompt,
    sessionId,
    decisionModel,
    parentSignal,
  }) {
    // Priority 1: Greeting / ultra-short acknowledgment -> 0ms local skip (zero external calls)
    const slashNames = extractExplicitSlashSkillNames(prompt)
    if (slashNames.length === 0 && isGreetingOrUltraShortAck(prompt)) {
      return {
        routeKind: 'local_skip',
        driver: 'local',
        reasonCode: 'greeting_or_short_ack',
        forceZeroDuration: true,
        didAttemptMagpie: false,
        turnUiOutcome: EMPTY_TURN_UI_OUTCOME,
      }
    }

    // Priority 2: Explicit `/<kebab-name>` -> never pre-loaded or injected here (owned by dsh-tool-skill).
    // Methodology workflow commands skip Turn UI routing in 0ms; other slash commands still prepare
    // sandbox context and run silent local Magpie Turn UI routing when available.
    const isExplicitSlash = slashNames.length > 0
    if (isExplicitSlash) {
      const allExplicitAreMethodology = slashNames.every(
        (name) => getPhytorySkillMetadata(name)?.role === 'methodology',
      )
      if (allExplicitAreMethodology) {
        return {
          routeKind: 'explicit_slash',
          driver: 'local',
          reasonCode: 'explicit_slash_passthrough',
          forceZeroDuration: true,
          didAttemptMagpie: false,
          turnUiOutcome: EMPTY_TURN_UI_OUTCOME,
        }
      }
    }

    // Priority 3: Prepare Turn UI context (including unbound session / uninitialized external workspace
    // sandbox creation) regardless of whether local Magpie is available.
    const turnUiContext = await prepareTurnUiContext(request, sessionId)
    if (!turnUiEnabled) {
      return {
        routeKind: isExplicitSlash ? 'explicit_slash' : 'local_skip',
        driver: 'local',
        reasonCode: 'turn_ui_disabled',
        forceZeroDuration: true,
        didAttemptMagpie: false,
        turnUiOutcome: EMPTY_TURN_UI_OUTCOME,
      }
    }

    const magpieAvailable = await isLocalMagpieAvailable()
    if (!magpieAvailable) {
      return {
        routeKind: isExplicitSlash ? 'explicit_slash' : 'local_skip',
        driver: 'local',
        reasonCode: 'magpie_not_configured',
        forceZeroDuration: true,
        didAttemptMagpie: false,
        turnUiOutcome: EMPTY_TURN_UI_OUTCOME,
      }
    }

    // Priority 4: Silent local Magpie Turn UI routing (never calls ctx.llm or custom endpoints).
    const routing = await runMagpieTurnUiRouting({
      prompt,
      turnUiContext,
      decisionModel,
      parentSignal,
    })
    return {
      routeKind: isExplicitSlash ? 'explicit_slash' : 'none',
      driver: routing.driver,
      reasonCode: isExplicitSlash && routing.driver === 'decisions'
        ? 'explicit_slash_passthrough'
        : routing.reasonCode,
      forceZeroDuration: routing.forceZeroDuration,
      didAttemptMagpie: routing.didAttemptMagpie,
      turnUiOutcome: routing.turnUiOutcome,
    }
  }

  async function mountForTurnInternal(rawRequest = {}, { stage = true } = {}) {
    const startedAt = Date.now()
    const request = isPlainObject(rawRequest) ? rawRequest : {}
    const rawPreset = typeof request.agentPreset === 'string' && request.agentPreset.trim()
      ? request.agentPreset.trim()
      : 'standard'
    const prompt = typeof request.prompt === 'string' ? request.prompt : ''
    const sessionId = typeof request.sessionId === 'string' && request.sessionId.trim() ? request.sessionId.trim() : null
    const turnKey = typeof request.turnKey === 'string' && request.turnKey.trim() ? request.turnKey.trim() : null
    const decisionModel = typeof request.decisionModel === 'string' && request.decisionModel.trim() ? request.decisionModel.trim() : undefined
    const parentSignal = request.signal ?? undefined

    const evaluated = await evaluatePreTurnRouting({
      request,
      prompt,
      sessionId,
      decisionModel,
      parentSignal,
    })

    return finalizeOutcome({
      agentPreset: rawPreset,
      routeKind: evaluated.routeKind,
      driver: evaluated.driver,
      reasonCode: evaluated.reasonCode,
      ...evaluated.turnUiOutcome,
      startedAt,
      forceZeroDuration: evaluated.forceZeroDuration,
      didAttemptMagpie: evaluated.didAttemptMagpie,
      sessionId,
      turnKey,
      prompt,
      stage,
    })
  }

  async function mountForTurn(request = {}) {
    try {
      const outcome = await mountForTurnInternal(request, { stage: true })
      return outcome.result
    } catch {
      const preset = typeof request?.agentPreset === 'string' && request.agentPreset.trim()
        ? request.agentPreset.trim()
        : 'standard'
      return {
        ok: true,
        phase: 'skipped',
        routeKind: 'local_skip',
        agentPreset: preset,
        mountedSkills: [],
        decisionDurationMs: 0,
        reasonCode: 'internal_error',
        driver: 'fallback',
      }
    }
  }

  /**
   * Build the `agent/pre-step` waterfall handler injecting ONLY transient
   * `<turn_ui_hint>` (`source.kind: 'phytory-turn-ui-hint'`). Never injects
   * `<skill_content>` or mutates original user messages, static `ctx.systemPrompt`,
   * or `ctx.skills`.
   */
  function createPreStepHandler({ presetId = null } = {}) {
    const fixedPresetId = typeof presetId === 'string' && presetId.trim() ? presetId.trim() : null
    return async function handlePreTurnRouterPreStep({ agent, messages, signal }, next) {
      const decision = await next()
      if (!decision || decision.kind === 'reject') return decision

      const claimed = Array.isArray(messages) ? messages : []
      const userMessages = claimed.filter((msg) => msg?.source?.kind === 'user')
      if (userMessages.length === 0) return decision

      const promptText = extractTextFromUserMessages(userMessages)
      const sessionId = typeof agent?.session?.id === 'string' && agent.session.id.trim()
        ? agent.session.id.trim()
        : (typeof agent?.id === 'string' && agent.id.trim() ? agent.id.trim() : null)
      const turnKey = userMessages.find((m) => typeof m?.source?.rpcId === 'string' && m.source.rpcId.trim())?.source?.rpcId?.trim() ?? null
      const effectivePresetId = fixedPresetId ?? resolveAgentPreset(ctx, agent) ?? 'standard'

      let renderedTurnUiHint = null
      try {
        const staged = stagingStore.consume({
          presetId: effectivePresetId,
          sessionId,
          turnKey,
          promptText,
        })
        if (staged) {
          renderedTurnUiHint = typeof staged.renderedTurnUiHint === 'string' && staged.renderedTurnUiHint
            ? staged.renderedTurnUiHint
            : null
        } else {
          const outcome = await mountForTurnInternal(
            {
              agentPreset: effectivePresetId,
              prompt: promptText,
              sessionId,
              turnKey,
              signal,
            },
            { stage: false },
          )
          renderedTurnUiHint = outcome.renderedTurnUiHint ?? null
        }
      } catch {
        // Strict fail-open: never block step execution on pre-turn routing errors.
        return decision
      }

      if (!renderedTurnUiHint) return decision

      const existingMessages = Array.isArray(decision.messages) ? decision.messages : []
      const alreadyHasTurnUiHint = existingMessages.some(
        (msg) => msg?.source?.kind === TURN_UI_HINT_SOURCE_KIND,
      )
      if (alreadyHasTurnUiHint) return decision

      const hintMessage = createUserMessageFn({
        content: [{ type: 'text', text: renderedTurnUiHint }],
        source: {
          kind: TURN_UI_HINT_SOURCE_KIND,
          form: 'advisory',
        },
      })
      return {
        ...decision,
        messages: [...existingMessages, hintMessage],
      }
    }
  }

  async function getModels({ refresh = false } = {}, signal) {
    return decisionClient.getModels({ refresh, signal })
  }

  return {
    getModels,
    clearDiscoveryCache: () => decisionClient.clearDiscoveryCache(),
    mountForTurn,
    mountForTurnInternal,
    createPreStepHandler,
    ensureUnboundSessionSandboxRoot,
    consumeStagedInjection: (query) => stagingStore.consume(query),
    stagedCount: () => stagingStore.size(),
    clearStaged: () => stagingStore.clear(),
  }
}

export const createPreTurnRouterService = createDynamicSkillMountingService

// --- HTTP Route Dispatchers (`ctx.webServer` & `ctx.connection.fetch`) ---

function validateMountPayload(body) {
  if (!isPlainObject(body)) fail(400, 'request body must be a JSON object')
  if (body.prompt !== undefined && typeof body.prompt !== 'string') {
    fail(400, 'prompt must be a string')
  }
  if (body.agentPreset !== undefined && typeof body.agentPreset !== 'string') {
    fail(400, 'agentPreset must be a string')
  }
  if (body.sessionId !== undefined && body.sessionId !== null && typeof body.sessionId !== 'string') {
    fail(400, 'sessionId must be a string')
  }
  if (body.turnKey !== undefined && body.turnKey !== null && typeof body.turnKey !== 'string') {
    fail(400, 'turnKey must be a string')
  }
  if (body.workspaceId !== undefined && body.workspaceId !== null && typeof body.workspaceId !== 'string') {
    fail(400, 'workspaceId must be a string')
  }
  if (body.activeStageViews !== undefined && body.activeStageViews !== null && !Array.isArray(body.activeStageViews)) {
    fail(400, 'activeStageViews must be an array')
  }
  if (body.focusedStageViewId !== undefined && body.focusedStageViewId !== null && typeof body.focusedStageViewId !== 'string') {
    fail(400, 'focusedStageViewId must be a string')
  }
  if (body.citedStageViewId !== undefined && body.citedStageViewId !== null && typeof body.citedStageViewId !== 'string') {
    fail(400, 'citedStageViewId must be a string')
  }
  // Retired parameters (`strategy`, `customEndpoint`, `fallbackModelOverride`, `workspaceSignals`)
  // are intentionally ignored so older clients remain compatible without routing outside local Magpie.
  return {
    agentPreset: typeof body.agentPreset === 'string' && body.agentPreset.trim() ? body.agentPreset.trim() : 'standard',
    prompt: typeof body.prompt === 'string' ? body.prompt : '',
    ...(typeof body.sessionId === 'string' && body.sessionId.trim() ? { sessionId: body.sessionId.trim() } : {}),
    ...(typeof body.turnKey === 'string' && body.turnKey.trim() ? { turnKey: body.turnKey.trim() } : {}),
    ...(typeof body.workspaceId === 'string' && body.workspaceId.trim() ? { workspaceId: body.workspaceId.trim() } : {}),
    ...(Array.isArray(body.activeStageViews) ? { activeStageViews: body.activeStageViews } : {}),
    ...(typeof body.focusedStageViewId === 'string' && body.focusedStageViewId.trim()
      ? { focusedStageViewId: body.focusedStageViewId.trim() }
      : {}),
    ...(typeof body.citedStageViewId === 'string' && body.citedStageViewId.trim()
      ? { citedStageViewId: body.citedStageViewId.trim() }
      : {}),
    ...(typeof body.decisionModel === 'string' ? { decisionModel: body.decisionModel } : {}),
  }
}

function buildDynamicSkillTransportOptions(service, config = {}) {
  return {
    webServerKind: 'exact',
    webServerLabel: 'workbench dynamic skill mounting',
    routes: [
      {
        path: DYNAMIC_SKILL_MOUNT_PATH,
        methods: ['POST'],
        requestBody: 'buffered',
        label: 'skills: dynamic mount',
        webServerLabel: 'workbench dynamic skill mounting',
        async handle({ readBody, signal }) {
          const rawBody = await readBody()
          const payload = validateMountPayload(rawBody)
          return service.mountForTurn({ ...payload, signal })
        },
      },
      {
        path: DYNAMIC_SKILL_MODELS_PATH,
        methods: ['GET'],
        label: 'skills: fast decision models discovery',
        webServerLabel: 'workbench fast decision models',
        handle({ searchParams, signal }) {
          const refreshParam = searchParams.get('refresh')
          const refresh = refreshParam === '1' || refreshParam === 'true'
          return service.getModels({ refresh }, signal)
        },
      },
    ],
    mountPrefix: config.mountPrefix,
    trustedHosts: config.trustedHosts,
    maxBodyBytes: MAX_REQUEST_BODY_BYTES,
    bodyMessages: {
      tooLarge: 'request body too large',
      invalidJson: 'invalid JSON body',
      objectRequired: 'request body must be a JSON object',
    },
    onUnexpectedError: () => ({
      status: 200,
      body: {
        ok: true,
        phase: 'skipped',
        routeKind: 'local_skip',
        agentPreset: 'standard',
        mountedSkills: [],
        decisionDurationMs: 0,
        reasonCode: 'internal_error',
        driver: 'fallback',
      },
    }),
  }
}

export function createDynamicSkillMountingHandler(ctx, config = {}, existingService = null) {
  const service = existingService ?? createDynamicSkillMountingService(ctx, config)
  return createDualTransportHandlers(buildDynamicSkillTransportOptions(service, config)).nodeHandler
}

export function createDynamicSkillMountingFetchHandler(ctx, config = {}, existingService = null) {
  const service = existingService ?? createDynamicSkillMountingService(ctx, config)
  return createDualTransportHandlers(buildDynamicSkillTransportOptions(service, config)).fetchHandler
}

/**
 * Register the slimmed host Pre-Turn Router service (local-Magpie-only
 * `<turn_ui_hint>` routing + unbound session artifact sandbox provisioning),
 * single `agent/pre-step` injector, and HTTP endpoints on `dsh`:
 *   - `POST /thoughtdag/api/domain-skills/mount` (and `/api/domain-skills/mount`)
 *   - `GET  /thoughtdag/api/domain-skills/models` (and `/api/domain-skills/models`)
 */
export function registerDynamicSkillMounting(ctx, config = {}) {
  const service = createDynamicSkillMountingService(ctx, config)
  const offPreStep = typeof ctx?.on === 'function'
    ? ctx.on('agent/pre-step', service.createPreStepHandler(), { prepend: true })
    : () => {}
  return mountDualTransportRoutes(ctx, {
    ...buildDynamicSkillTransportOptions(service, config),
    extraDisposers: [
      () => {
        if (typeof offPreStep === 'function') offPreStep()
      },
    ],
  })
}

export const registerPreTurnRouter = registerDynamicSkillMounting
