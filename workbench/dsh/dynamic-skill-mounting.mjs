/**
 * Unified Host Pre-Turn Router: Dual-Driver Dynamic Skill Mounting + System One
 * `<turn_ui_hint>` UI Routing, shared one-shot turn injection staging, unbound
 * session artifact sandbox provisioning, atomic `0o600` redacted JSONL audit log,
 * and HTTP routes (`POST /thoughtdag/api/domain-skills/mount`,
 * `GET /thoughtdag/api/domain-skills/audit`) across built-in execution presets
 * (`standard`, `ptc`, `minimal`, `cordis`) (ADR-0018 / ADR-0019 / ADR-0034 Clause 4, #259).
 *
 * Strict invariants:
 *   - Discovers candidate skills from workspace/user `.dsh/skills/`, native Cordis
 *     `ctx.skills` providers, and optional `config.dynamicSkills` without requiring any
 *     `.phytorypack` or `Domain Mode` preset gate.
 *   - Routing precedence:
 *       1. Greeting / ultra-short acknowledgment -> 0ms local skip (zero external calls)
 *       2. Explicit `/<kebab-name>` -> 0ms local load (or 0ms passthrough for methodology slash workflows)
 *       3. Substantive free-form prompt -> single shared `<= 2,500ms` named parallel batch
 *          (`stage1:<batchIndex>` + `turn_ui`, zero positional array indexing) ->
 *          optional Top-5 Stage-2 full description refinement (0–3 skills, 2,000ms),
 *          hard 4,500ms total budget
 *   - Reuses shared dual-driver client (`./dual-driver-decision.mjs`) with strict fail-open.
 *   - Single outcome finalizer, shared staging store, and single `agent/pre-step` hook
 *     injecting `<skill_content>` (`source.kind: 'skill-invocation'`) and transient
 *     `<turn_ui_hint>` (`source.kind: 'phytory-turn-ui-hint'`) without mutating user prompt
 *     text, Output Citation truth source, static `ctx.systemPrompt` (KV-cache invariant),
 *     or calling `ctx.skills.invalidate()`.
 *   - Atomic `0o600` JSONL audit log strictly allowlisting 8 non-sensitive metadata fields.
 */
import { createHash, randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import {
  DYNAMIC_SKILL_AUDIT_PATH,
  DYNAMIC_SKILL_MAX_MOUNTED,
  DYNAMIC_SKILL_MOUNT_PATH,
  DYNAMIC_SKILL_NAME_RE,
  DYNAMIC_SKILL_STAGE1_BATCH_SIZE,
  DYNAMIC_SKILL_STAGE1_MAX_INPUT_BYTES,
  DYNAMIC_SKILL_STAGE1_TIMEOUT_MS,
  DYNAMIC_SKILL_STAGE1_TOP_K,
  DYNAMIC_SKILL_STAGE2_MAX_INPUT_BYTES,
  DYNAMIC_SKILL_STAGE2_TIMEOUT_MS,
  DYNAMIC_SKILL_TOTAL_TIMEOUT_MS,
  aggregateStage1Candidates,
  buildStage1DecisionsRequest,
  buildStage1LlmPrompt,
  buildStage1SystemOneRequest,
  buildStage2DecisionsRequest,
  buildStage2LlmPrompt,
  buildStage2SystemOneRequest,
  extractExplicitSlashSkillNames,
  isGreetingOrUltraShortAck,
  parseStage1DecisionResponse,
  parseStage1LlmResponse,
  parseStage2DecisionResponse,
  parseStage2LlmResponse,
  partitionSkillCatalogIntoBatches,
  renderDynamicSkillContent,
  sanitizeDynamicSkillAuditEntry,
} from '../../packages/workbench-protocols/src/dynamic-skill-mounting-contract.mjs'
import {
  buildSessionArtifactScopeId,
  parseSessionArtifactScopeId,
} from '../../packages/workbench-protocols/src/generative-artifact-contract.mjs'
import {
  SYMLINK_POLICIES,
  readConfinedFile,
} from '../../packages/workbench-protocols/src/hardened-local-fs.mjs'
import {
  EXCLUDED_UPSTREAM_MISC_SKILLS,
  RETIRED_SKILL_NAMES,
  getPhytorySkillMetadata,
} from '../../packages/workbench-protocols/src/phytory-skills-catalog.mjs'
import {
  TURN_UI_HINT_SOURCE_KIND,
  TURN_UI_ROUTING_MAX_INPUT_BYTES,
  TURN_UI_ROUTING_TIMEOUT_MS,
  buildTurnUiDecisionsRequest,
  buildTurnUiLlmPrompt,
  buildTurnUiSystemOneRequest,
  normalizeActiveStageViews,
  parseTurnUiDecisionResponse,
  parseTurnUiLlmResponse,
  renderTurnUiHint,
} from '../../packages/workbench-protocols/src/turn-ui-routing-contract.mjs'
import {
  createDecisionBudget,
  createDualDriverDecisionClient,
  sanitizeReasonCode,
} from './dual-driver-decision.mjs'
import {
  createDualTransportHandlers,
  detectGitWorkspaceSignals,
  failHostRoute as fail,
  inferSkillSource,
  isPlainObject,
  mountDualTransportRoutes,
  resolveWorkspaceCwd,
  safeService,
} from './host-utils.mjs'
import {
  createRedactedJsonlAuditStore,
  resolveDefaultAuditFilePath,
} from './redacted-audit-store.mjs'

export {
  DYNAMIC_SKILL_AUDIT_PATH,
  DYNAMIC_SKILL_MOUNT_PATH,
  TURN_UI_HINT_SOURCE_KIND,
  TURN_UI_ROUTING_TIMEOUT_MS,
}

const MAX_REQUEST_BODY_BYTES = 64 * 1024
const DEFAULT_MAX_AUDIT_EVENTS = 500
const DEFAULT_STAGING_TTL_MS = 120_000
const DEFAULT_MAX_STAGED_ENTRIES = 512
const DEFAULT_MAX_CONCURRENT = 8
const DEFAULT_MAX_OUTPUT_TOKENS = 384

const TURN_UI_BATCH_KEY = 'turn_ui'
const EMPTY_TURN_UI_OUTCOME = Object.freeze({
  turnUiHint: null,
  renderedTurnUiHint: null,
})

const EXCLUDED_SKILL_NAMES = new Set([
  ...EXCLUDED_UPSTREAM_MISC_SKILLS,
  ...RETIRED_SKILL_NAMES,
])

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

function stripYamlFrontmatter(rawText) {
  if (typeof rawText !== 'string') return ''
  const normalized = rawText.replace(/\r\n/g, '\n')
  if (!normalized.startsWith('---\n')) return normalized.trim()
  const closeIdx = normalized.indexOf('\n---\n', 4)
  if (closeIdx === -1) return normalized.trim()
  return normalized.slice(closeIdx + 5).trim()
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

function matchesWorkspaceSignals(requiredSignals, availableSignals) {
  if (!Array.isArray(requiredSignals) || requiredSignals.length === 0) return true
  const available = new Set(
    (Array.isArray(availableSignals) ? availableSignals : [])
      .map((s) => String(s).trim().toLowerCase())
      .filter(Boolean),
  )
  return requiredSignals.every((req) => available.has(String(req).trim().toLowerCase()))
}

function toMountedSkillSummary(skill) {
  const subdomain = (typeof skill.groupLabel === 'string' && skill.groupLabel.trim())
    ? skill.groupLabel.trim()
    : (typeof skill.group === 'string' && skill.group.trim()
        ? skill.group.trim()
        : (typeof skill.category === 'string' && skill.category.trim() ? skill.category.trim() : ''))
  const summary = (typeof skill.routeSummary === 'string' && skill.routeSummary.trim())
    ? skill.routeSummary.trim()
    : (typeof skill.description === 'string' ? skill.description.trim().slice(0, 240) : '')
  return {
    id: skill.name,
    subdomain,
    ...(typeof skill.source === 'string' && skill.source.trim() ? { source: skill.source.trim() } : {}),
    summary,
    ...(typeof skill.group === 'string' && skill.group.trim() ? { group: skill.group.trim() } : {}),
    ...(typeof skill.titleZh === 'string' && skill.titleZh.trim() ? { titleZh: skill.titleZh.trim() } : {}),
  }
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

/**
 * Execute a named collection of dual-driver decision requests in one parallel batch
 * and correlate responses strictly by string `key` (zero positional offset indexing).
 */
async function executeNamedDecisionBatch(
  decisionClient,
  namedEntries,
  {
    totalTimeoutMs,
    callTimeoutMs,
    maxConcurrent,
    signal,
    warmDiscovery = true,
  },
) {
  const activeEntries = []
  const seenKeys = new Set()
  for (const entry of namedEntries) {
    if (!entry || typeof entry.key !== 'string' || !entry.key || !entry.request) continue
    if (seenKeys.has(entry.key)) {
      throw new Error(`Duplicate pre-turn batch key: ${entry.key}`)
    }
    seenKeys.add(entry.key)
    activeEntries.push(entry)
  }

  if (activeEntries.length === 0) {
    return {
      timedOut: false,
      aborted: false,
      responsesByKey: new Map(),
    }
  }

  const batchRes = await decisionClient.decideBatch(
    activeEntries.map((entry) => entry.request),
    {
      totalTimeoutMs,
      callTimeoutMs,
      concurrency: Math.min(activeEntries.length, maxConcurrent),
      signal,
      warmDiscovery,
    },
  )

  const responsesByKey = new Map()
  for (let idx = 0; idx < activeEntries.length; idx += 1) {
    responsesByKey.set(activeEntries[idx].key, batchRes.results[idx] ?? null)
  }

  return {
    timedOut: Boolean(batchRes.timedOut),
    aborted: Boolean(batchRes.aborted),
    responsesByKey,
  }
}

// --- Atomic 0o600 redacted JSONL audit log ---

function defaultAuditFilePath(config = {}) {
  return resolveDefaultAuditFilePath(config, 'dynamic-skills', 'audit.jsonl')
}

// --- One-shot bounded staging store for pre-routed turns ---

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
    stage({ presetId, sessionId, turnKey, promptHash, renderedSkills, renderedTurnUiHint = null, result }) {
      const now = Date.now()
      prune(now)
      const token = randomUUID()
      const record = {
        token,
        presetId: presetId || 'standard',
        sessionId: sessionId || null,
        turnKey: turnKey || null,
        promptHash,
        renderedSkills,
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
  const stage1BatchSize = toPositiveInt(config.stage1BatchSize, DYNAMIC_SKILL_STAGE1_BATCH_SIZE, 500)
  const stage1TopK = toPositiveInt(config.stage1TopK, DYNAMIC_SKILL_STAGE1_TOP_K, 20)
  const stage1TimeoutMs = toPositiveInt(config.stage1TimeoutMs, DYNAMIC_SKILL_STAGE1_TIMEOUT_MS, 30_000)
  const stage2TimeoutMs = toPositiveInt(config.stage2TimeoutMs, DYNAMIC_SKILL_STAGE2_TIMEOUT_MS, 30_000)
  const totalTimeoutMs = toPositiveInt(config.totalTimeoutMs, DYNAMIC_SKILL_TOTAL_TIMEOUT_MS, 60_000)
  const turnUiTimeoutMs = toPositiveInt(
    config.turnUiTimeoutMs,
    Math.min(TURN_UI_ROUTING_TIMEOUT_MS, stage1TimeoutMs),
    TURN_UI_ROUTING_TIMEOUT_MS,
  )
  const turnUiEnabled = config.enableTurnUiRouting !== false
  const maxConcurrent = toPositiveInt(config.maxConcurrent, DEFAULT_MAX_CONCURRENT, 32)
  const maxOutputTokens = toPositiveInt(config.maxOutputTokens, DEFAULT_MAX_OUTPUT_TOKENS, 1024)
  const maxAuditEvents = toPositiveInt(config.maxAuditEvents, DEFAULT_MAX_AUDIT_EVENTS, 2000)
  const stagingTtlMs = toPositiveInt(config.stagingTtlMs, DEFAULT_STAGING_TTL_MS, 600_000)
  const defaultStrategy = typeof config.strategy === 'string' && config.strategy.trim() ? config.strategy.trim() : 'auto'
  const renderSkillFn = typeof config.renderSkillContent === 'function'
    ? config.renderSkillContent
    : renderDynamicSkillContent
  const renderTurnUiHintFn = typeof config.renderTurnUiHint === 'function'
    ? config.renderTurnUiHint
    : renderTurnUiHint
  const createUserMessageFn = typeof config.createUserMessage === 'function'
    ? config.createUserMessage
    : defaultCreateUserMessage

  const decisionClient = config.decisionClient ?? createDualDriverDecisionClient(ctx, {
    maxInputBytes: DYNAMIC_SKILL_STAGE1_MAX_INPUT_BYTES,
    maxOutputTokens,
    timeoutMs: totalTimeoutMs,
    callTimeoutMs: stage1TimeoutMs,
    discoveryTimeoutMs: Math.min(2000, stage1TimeoutMs),
    maxConcurrent,
    concurrencyPolicy: 'queue',
    fetch: config.fetch,
    resolveMagpieProfile: config.resolveMagpieProfile,
    provider: config.provider,
    model: config.model,
  })

  const auditStore = createRedactedJsonlAuditStore({
    filePath: defaultAuditFilePath(config),
    maxEvents: maxAuditEvents,
    sanitizeEntry: sanitizeDynamicSkillAuditEntry,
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
    const sessionSandboxRoot = !boundWorkspaceId && sessionId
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

  function buildTurnUiDecisionRequest({
    prompt,
    turnUiContext,
    strategy,
    decisionModel,
    customEndpoint,
    fallbackModelOverride,
    budgetMs,
  }) {
    if (!turnUiEnabled) return null
    const effectiveBudgetMs = Math.min(turnUiTimeoutMs, budgetMs, TURN_UI_ROUTING_TIMEOUT_MS)
    if (effectiveBudgetMs <= 0) return null
    const normalizedStageViews = turnUiContext?.normalizedStageViews ?? []
    const focusedStageViewId = turnUiContext?.focusedStageViewId ?? null
    const citedStageViewId = turnUiContext?.citedStageViewId ?? null

    return {
      strategy,
      ...(decisionModel ? { decisionModel } : {}),
      ...(customEndpoint ? { customEndpoint } : {}),
      ...(fallbackModelOverride ? { fallbackModelOverride } : {}),
      totalTimeoutMs: effectiveBudgetMs,
      callTimeoutMs: effectiveBudgetMs,
      maxInputBytes: TURN_UI_ROUTING_MAX_INPUT_BYTES,
      maxOutputTokens,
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
      systemone: {
        buildRequest: ({ model, maxInputBytes }) => buildTurnUiSystemOneRequest({
          model,
          prompt,
          activeStageViews: normalizedStageViews,
          focusedStageViewId,
          citedStageViewId,
          maxInputBytes,
        }),
        validate: (payload) => parseTurnUiDecisionResponse(payload, normalizedStageViews),
      },
      llm: {
        buildPrompt: ({ maxInputBytes }) => buildTurnUiLlmPrompt({
          prompt,
          activeStageViews: normalizedStageViews,
          focusedStageViewId,
          citedStageViewId,
          maxInputBytes,
        }),
        validate: (parsedObj) => parseTurnUiLlmResponse(parsedObj, normalizedStageViews),
      },
    }
  }

  function resolveTurnUiOutcome(turnUiRes, turnUiContext) {
    if (!turnUiRes || !turnUiRes.ok || !turnUiRes.value) {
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

  function resolveSkillRegistry(sessionId = null) {
    if (config.skillRegistry) return config.skillRegistry
    const agents = safeService(ctx, 'agents')
    const presets = safeService(ctx, 'agentPresets')
    const live = sessionId && typeof agents?.get === 'function' ? agents.get(sessionId) : undefined
    if (live && typeof presets?.serviceFor === 'function') {
      const scoped = presets.serviceFor(live, 'skills')
      if (scoped) return scoped
    }
    return safeService(ctx, 'skills') ?? null
  }

  function resolveEffectiveCwd(request = {}) {
    if (typeof request.cwd === 'string' && request.cwd.trim()) {
      return request.cwd.trim()
    }
    return resolveWorkspaceCwd(ctx, {
      sessionId: request.sessionId,
      workspaceId: request.workspaceId,
      defaultCwd: config.defaultCwd,
      fallbackToProcessCwd: false,
    })
  }

  function resolveEffectiveSignals(request, cwd) {
    if (Array.isArray(request.workspaceSignals)) {
      return request.workspaceSignals.map((s) => String(s).trim()).filter(Boolean)
    }
    if (typeof config.detectWorkspaceSignals === 'function') {
      return config.detectWorkspaceSignals(cwd) ?? []
    }
    return detectGitWorkspaceSignals(cwd)
  }

  async function discoverCandidateSkills({ presetId, sessionId, cwd, workspaceSignals, signal }) {
    const rawItems = []

    const configuredDynamic = typeof config.dynamicSkills === 'function'
      ? await config.dynamicSkills({ presetId, sessionId, cwd, workspaceSignals, signal })
      : config.dynamicSkills
    if (Array.isArray(configuredDynamic)) {
      for (const item of configuredDynamic) {
        if (item && typeof item === 'object') {
          rawItems.push({ ...item, _fromExplicitDynamicConfig: true })
        }
      }
    }

    const registry = resolveSkillRegistry(sessionId)
    if (registry && typeof registry.list === 'function') {
      try {
        const listOpts = {
          ...(cwd ? { cwd } : {}),
          ...(signal ? { signal } : {}),
        }
        const listed = await registry.list(listOpts)
        const entries = Array.isArray(listed)
          ? listed
          : (Array.isArray(listed?.skills) ? listed.skills : [])
        for (const item of entries) {
          if (item && typeof item === 'object') {
            rawItems.push(item)
          }
        }
      } catch { /* fail open when registry listing fails */ }
    }

    const slashEligibleMap = new Map()
    const discoveredRoleByName = new Map()
    const routableSkills = []
    const seen = new Set()

    for (const raw of rawItems) {
      const name = typeof raw.name === 'string' ? raw.name.trim() : ''
      if (!name || !DYNAMIC_SKILL_NAME_RE.test(name) || seen.has(name)) continue
      if (EXCLUDED_SKILL_NAMES.has(name)) continue
      if (raw.disabled === true) continue

      const isExplicitDynamic = raw._fromExplicitDynamicConfig === true
        || raw.skillMounting === 'dynamic'
        || raw.metadata?.skillMounting === 'dynamic'

      if (!isExplicitDynamic && (raw.userInvocable === false || raw.invocation?.userInvocable === false)) {
        continue
      }

      const baseMeta = getPhytorySkillMetadata(name)
      const requiredSignals = Array.isArray(raw.workspaceSignals)
        ? raw.workspaceSignals
        : (Array.isArray(baseMeta?.workspaceSignals) ? baseMeta.workspaceSignals : null)
      if (!matchesWorkspaceSignals(requiredSignals, workspaceSignals)) {
        continue
      }

      seen.add(name)

      const role = typeof raw.role === 'string' && raw.role.trim()
        ? raw.role.trim()
        : (baseMeta?.role ?? 'research-action')
      discoveredRoleByName.set(name, role)
      const isUserOnly = baseMeta?.invocationPolicy === 'user-only'
        || raw.invocationPolicy === 'user-only'
        || raw.disableModelInvocation === true
        || (!isExplicitDynamic && (raw.invocation?.modelInvocable === false || raw.modelInvocable === false))

      const rawPath = typeof raw.path === 'string' && raw.path.trim()
        ? raw.path.trim()
        : (raw.resourceBase?.kind === 'directory' && typeof raw.resourceBase.path === 'string'
            ? raw.resourceBase.path.trim()
            : undefined)
      const source = typeof raw.source === 'string' && raw.source.trim()
        ? raw.source.trim()
        : (typeof raw.provider === 'string' && raw.provider.trim()
            ? raw.provider.trim()
            : inferSkillSource(rawPath))

      const normalized = {
        name,
        role,
        description: (typeof raw.description === 'string' && raw.description.trim())
          ? raw.description.trim()
          : (baseMeta?.description ?? ''),
        routeSummary: (typeof raw.routeSummary === 'string' && raw.routeSummary.trim())
          ? raw.routeSummary.trim()
          : (typeof raw.metadata?.routeSummary === 'string' && raw.metadata.routeSummary.trim()
              ? raw.metadata.routeSummary.trim()
              : undefined),
        group: (typeof raw.group === 'string' && raw.group.trim())
          ? raw.group.trim()
          : (typeof raw.metadata?.group === 'string' && raw.metadata.group.trim()
              ? raw.metadata.group.trim()
              : baseMeta?.category),
        groupLabel: (typeof raw.groupLabel === 'string' && raw.groupLabel.trim())
          ? raw.groupLabel.trim()
          : (typeof raw.metadata?.groupLabel === 'string' && raw.metadata.groupLabel.trim()
              ? raw.metadata.groupLabel.trim()
              : undefined),
        category: baseMeta?.category ?? raw.category,
        titleZh: (typeof raw.titleZh === 'string' && raw.titleZh.trim())
          ? raw.titleZh.trim()
          : baseMeta?.titleZh,
        invocationPolicy: isUserOnly ? 'user-only' : 'composable',
        disableModelInvocation: isUserOnly,
        source,
        provider: typeof raw.provider === 'string' && raw.provider.trim() ? raw.provider.trim() : 'skills',
        ...(rawPath ? { path: rawPath } : {}),
        ...(typeof raw.rootDir === 'string' && raw.rootDir.trim() ? { rootDir: raw.rootDir.trim() } : {}),
        ...(raw.resourceBase ? { resourceBase: raw.resourceBase } : {}),
        ...(typeof raw.content === 'string' ? { content: raw.content } : {}),
        ...(typeof raw.body === 'string' ? { body: raw.body } : {}),
        isExplicitDynamic,
      }

      // Base methodology skills (/triage, /wayfinder, /grill-me, etc.) are workflow commands
      // handled directly by dsh-tool-skill rather than dynamic research-action skill mounting.
      if (role !== 'methodology' || isExplicitDynamic) {
        slashEligibleMap.set(name, normalized)
      }

      if (role !== 'methodology' && !isUserOnly) {
        routableSkills.push(normalized)
      }
    }

    return { registry, slashEligibleMap, routableSkills, discoveredRoleByName }
  }

  async function loadSingleSkillPayload(indexed, { registry, cwd, signal }) {
    if (typeof indexed.content === 'string' || typeof indexed.body === 'string') {
      const content = stripYamlFrontmatter(indexed.content ?? indexed.body)
      const resourceBase = indexed.resourceBase
        ?? (typeof indexed.rootDir === 'string' && typeof indexed.path === 'string'
          ? { kind: 'directory', path: dirname(resolve(indexed.rootDir, indexed.path)) }
          : (typeof indexed.path === 'string' && isAbsolute(indexed.path)
              ? { kind: 'directory', path: dirname(indexed.path) }
              : undefined))
      return {
        name: indexed.name,
        description: indexed.description,
        provider: indexed.provider || 'skills',
        ...(resourceBase ? { resourceBase } : {}),
        ...(indexed.path ? { path: indexed.path } : {}),
        content,
      }
    }

    if (indexed.rootDir && indexed.path && !isAbsolute(indexed.path)) {
      const confined = await readConfinedFile({
        rootDir: indexed.rootDir,
        relativePath: indexed.path,
        symlinkPolicy: SYMLINK_POLICIES.REJECT_ALL,
      })
      if (!confined.ok || !confined.body) return null
      const targetPath = confined.target || confined.targetReal || resolve(indexed.rootDir, indexed.path)
      return {
        name: indexed.name,
        description: indexed.description,
        provider: indexed.provider || 'skills',
        resourceBase: { kind: 'directory', path: dirname(targetPath) },
        path: targetPath,
        content: stripYamlFrontmatter(confined.body.toString('utf8')),
      }
    }

    if (registry && typeof registry.get === 'function') {
      try {
        const getOpts = {
          ...(cwd ? { cwd } : {}),
          ...(signal ? { signal } : {}),
        }
        const loaded = await registry.get(indexed.name, getOpts)
        if (loaded && typeof loaded.content === 'string') {
          return {
            name: loaded.name || indexed.name,
            description: loaded.description || indexed.description,
            provider: loaded.provider || indexed.provider || 'skills',
            ...(loaded.resourceBase ? { resourceBase: loaded.resourceBase } : {}),
            ...(loaded.path ? { path: loaded.path } : {}),
            content: loaded.content,
          }
        }
      } catch { /* fall through to confined file check */ }
    }

    if (typeof indexed.path === 'string' && isAbsolute(indexed.path)) {
      const absFile = indexed.path.endsWith('.md') ? indexed.path : resolve(indexed.path, 'SKILL.md')
      const confined = await readConfinedFile({
        rootDir: dirname(absFile),
        relativePath: basename(absFile),
        symlinkPolicy: SYMLINK_POLICIES.REJECT_ALL,
      })
      if (!confined.ok || !confined.body) return null
      const targetPath = confined.targetReal || absFile
      return {
        name: indexed.name,
        description: indexed.description,
        provider: indexed.provider || 'skills',
        resourceBase: { kind: 'directory', path: dirname(targetPath) },
        path: targetPath,
        content: stripYamlFrontmatter(confined.body.toString('utf8')),
      }
    }

    return null
  }

  async function loadRenderedSkills(selectedNames, candidateMap, { registry, cwd, signal }) {
    const renderedSkills = []
    const mountedSummaries = []
    const seen = new Set()

    for (const rawName of selectedNames) {
      if (typeof rawName !== 'string') continue
      const name = rawName.trim()
      if (!name || seen.has(name)) continue
      const indexed = candidateMap.get(name)
      if (!indexed) continue
      seen.add(name)

      let loaded
      try {
        loaded = await loadSingleSkillPayload(indexed, { registry, cwd, signal })
      } catch {
        loaded = null
      }
      if (!loaded) continue

      const rendered = renderSkillFn(loaded)
      renderedSkills.push({ name: loaded.name, text: rendered })
      mountedSummaries.push(toMountedSkillSummary(indexed))
      if (mountedSummaries.length >= DYNAMIC_SKILL_MAX_MOUNTED) break
    }

    return { renderedSkills, mountedSummaries }
  }

  async function isAnyDecisionDriverAvailable({ strategy, customEndpoint }) {
    if (strategy === 'custom_systemone') {
      return Boolean(customEndpoint)
    }
    const hasProbeApis = typeof decisionClient?.resolveMagpieProfile === 'function'
      || typeof decisionClient?.isLlmFallbackAvailable === 'function'
    if (!hasProbeApis) return true
    if (typeof decisionClient.resolveMagpieProfile === 'function') {
      try {
        const profile = await decisionClient.resolveMagpieProfile()
        if (profile) return true
      } catch { /* fall through */ }
    }
    if (strategy !== 'magpie_only' && typeof decisionClient.isLlmFallbackAvailable === 'function') {
      try {
        if (decisionClient.isLlmFallbackAvailable()) return true
      } catch { /* fall through */ }
    }
    return false
  }

  function buildStage1BatchDecisionRequest({
    prompt,
    batch,
    batchIndex,
    batchCount,
    strategy,
    decisionModel,
    customEndpoint,
    fallbackModelOverride,
  }) {
    const batchAllowed = new Set(batch.map((s) => s.name))
    return {
      strategy,
      ...(decisionModel ? { decisionModel } : {}),
      ...(customEndpoint ? { customEndpoint } : {}),
      ...(fallbackModelOverride ? { fallbackModelOverride } : {}),
      maxInputBytes: DYNAMIC_SKILL_STAGE1_MAX_INPUT_BYTES,
      maxOutputTokens,
      decisions: {
        buildRequest: ({ model, maxInputBytes }) => buildStage1DecisionsRequest({
          model,
          prompt,
          batch,
          batchIndex,
          batchCount,
          maxInputBytes,
        }),
        validate: (payload) => parseStage1DecisionResponse(payload, batchAllowed),
      },
      systemone: {
        buildRequest: ({ model, maxInputBytes }) => buildStage1SystemOneRequest({
          model,
          prompt,
          batch,
          batchIndex,
          batchCount,
          maxInputBytes,
        }),
        validate: (payload) => parseStage1DecisionResponse(payload, batchAllowed),
      },
      llm: {
        buildPrompt: ({ maxInputBytes }) => buildStage1LlmPrompt({
          prompt,
          batch,
          batchIndex,
          batchCount,
          maxInputBytes,
        }),
        validate: (parsedObj) => parseStage1LlmResponse(parsedObj, batchAllowed),
      },
    }
  }

  async function finalizeOutcome({
    agentPreset,
    routeKind,
    phase,
    driver,
    reasonCode,
    mountedSkills = [],
    renderedSkills = [],
    turnUiHint = null,
    renderedTurnUiHint = null,
    startedAt,
    forceZeroDuration = false,
    sessionId = null,
    turnKey = null,
    prompt = '',
    stage = true,
    recordAudit = true,
  }) {
    const decisionDurationMs = (
      forceZeroDuration
      || routeKind === 'none'
      || routeKind === 'local_skip'
    )
      ? 0
      : Math.max(0, Date.now() - startedAt)
    const safeReason = sanitizeReasonCode(reasonCode, 'unknown')

    const result = {
      ok: true,
      phase,
      routeKind,
      agentPreset,
      mountedSkills,
      decisionDurationMs,
      reasonCode: safeReason,
      driver,
      ...(turnUiHint ? { turnUiHint } : {}),
    }

    let injectionToken
    if (stage && routeKind !== 'none') {
      injectionToken = stagingStore.stage({
        presetId: agentPreset,
        sessionId,
        turnKey,
        promptHash: hashPrompt(prompt),
        renderedSkills,
        renderedTurnUiHint,
        result,
      })
    }

    const publicResult = injectionToken ? { ...result, injectionToken } : result

    if (recordAudit) {
      await auditStore.append({
        timestamp: new Date().toISOString(),
        agentPreset,
        routeKind,
        driver,
        durationMs: decisionDurationMs,
        mountedSkillIds: mountedSkills.map((s) => s.id),
        phase,
        reasonCode: safeReason,
      })
    }

    return {
      result: publicResult,
      renderedSkills,
      renderedTurnUiHint,
      turnUiHint,
    }
  }

  async function evaluatePreTurnRouting({
    request,
    rawPreset,
    prompt,
    sessionId,
    strategy,
    decisionModel,
    customEndpoint,
    fallbackModelOverride,
    parentSignal,
  }) {
    // Priority 1: Greeting / ultra-short acknowledgment -> 0ms local skip (zero external calls)
    const slashNames = extractExplicitSlashSkillNames(prompt)
    if (slashNames.length === 0 && isGreetingOrUltraShortAck(prompt)) {
      return {
        skillDecision: {
          routeKind: 'local_skip',
          phase: 'skipped',
          driver: 'local',
          reasonCode: 'greeting_or_short_ack',
          mountedSkills: [],
          renderedSkills: [],
        },
        turnUiOutcome: EMPTY_TURN_UI_OUTCOME,
      }
    }

    const cwd = resolveEffectiveCwd(request)
    const workspaceSignals = resolveEffectiveSignals(request, cwd)
    const { registry, slashEligibleMap, routableSkills, discoveredRoleByName } = await discoverCandidateSkills({
      presetId: rawPreset,
      sessionId,
      cwd,
      workspaceSignals,
      signal: parentSignal,
    })

    // Priority 2: Explicit `/<kebab-name>` -> always 0ms skip skill selection & load directly;
    // split Turn UI routing by role (ADR-0037):
    //   - All explicit skills have `methodology` role -> skip Turn UI routing in 0ms
    //   - Any explicit skill is `research-action` or external/custom -> run Turn UI routing normally
    if (slashNames.length > 0) {
      const matchedSlashNames = slashNames
        .filter((name) => slashEligibleMap.has(name))
        .slice(0, DYNAMIC_SKILL_MAX_MOUNTED)
      let renderedSkills = []
      let mountedSummaries = []
      let skillPhase = 'skipped'
      let skillReasonCode = 'explicit_slash_passthrough'
      if (matchedSlashNames.length > 0) {
        const loaded = await loadRenderedSkills(
          matchedSlashNames,
          slashEligibleMap,
          { registry, cwd, signal: parentSignal },
        )
        renderedSkills = loaded.renderedSkills
        mountedSummaries = loaded.mountedSummaries
        skillPhase = mountedSummaries.length > 0 ? 'mounted' : 'skipped'
        skillReasonCode = mountedSummaries.length > 0 ? 'explicit_slash' : 'explicit_slash_unreadable'
      }

      const resolveExplicitSkillRole = (name) => (
        discoveredRoleByName.get(name)
        ?? getPhytorySkillMetadata(name)?.role
        ?? 'research-action'
      )
      const allExplicitAreMethodology = slashNames.every(
        (name) => resolveExplicitSkillRole(name) === 'methodology',
      )

      if (allExplicitAreMethodology) {
        return {
          skillDecision: {
            routeKind: 'explicit_slash',
            phase: skillPhase,
            driver: 'local',
            reasonCode: skillReasonCode,
            mountedSkills: mountedSummaries,
            renderedSkills,
            forceZeroDuration: true,
          },
          turnUiOutcome: EMPTY_TURN_UI_OUTCOME,
        }
      }

      const turnUiContext = await prepareTurnUiContext(request, sessionId)
      const driverAvailable = await isAnyDecisionDriverAvailable({ strategy, customEndpoint })
      if (!driverAvailable) {
        return {
          skillDecision: {
            routeKind: 'explicit_slash',
            phase: skillPhase,
            driver: 'local',
            reasonCode: skillReasonCode,
            mountedSkills: mountedSummaries,
            renderedSkills,
            forceZeroDuration: true,
          },
          turnUiOutcome: EMPTY_TURN_UI_OUTCOME,
        }
      }

      const turnUiBudget = createDecisionBudget(
        Math.min(turnUiTimeoutMs, totalTimeoutMs, TURN_UI_ROUTING_TIMEOUT_MS),
        parentSignal,
      )
      try {
        const budgetMs = turnUiBudget.remainingMs()
        const turnUiReq = !turnUiBudget.signal.aborted && budgetMs > 0
          ? buildTurnUiDecisionRequest({
              prompt,
              turnUiContext,
              strategy,
              decisionModel,
              customEndpoint,
              fallbackModelOverride,
              budgetMs,
            })
          : null
        if (!turnUiReq) {
          return {
            skillDecision: {
              routeKind: 'explicit_slash',
              phase: skillPhase,
              driver: 'local',
              reasonCode: skillReasonCode,
              mountedSkills: mountedSummaries,
              renderedSkills,
              forceZeroDuration: true,
            },
            turnUiOutcome: EMPTY_TURN_UI_OUTCOME,
          }
        }

        const namedBatch = await executeNamedDecisionBatch(
          decisionClient,
          [{ key: TURN_UI_BATCH_KEY, request: turnUiReq }],
          {
            totalTimeoutMs: budgetMs,
            callTimeoutMs: budgetMs,
            maxConcurrent: 1,
            signal: turnUiBudget.signal,
            warmDiscovery: true,
          },
        )
        const turnUiRes = namedBatch.responsesByKey.get(TURN_UI_BATCH_KEY)
        const turnUiOutcome = resolveTurnUiOutcome(turnUiRes, turnUiContext)
        const resolvedDriver = turnUiRes?.ok && turnUiRes.driver
          ? turnUiRes.driver
          : (turnUiRes?.driver ?? 'fallback')
        return {
          skillDecision: {
            routeKind: 'explicit_slash',
            phase: skillPhase,
            driver: resolvedDriver,
            reasonCode: skillReasonCode,
            mountedSkills: mountedSummaries,
            renderedSkills,
            forceZeroDuration: false,
          },
          turnUiOutcome,
        }
      } catch {
        return {
          skillDecision: {
            routeKind: 'explicit_slash',
            phase: skillPhase,
            driver: 'fallback',
            reasonCode: skillReasonCode,
            mountedSkills: mountedSummaries,
            renderedSkills,
            forceZeroDuration: false,
          },
          turnUiOutcome: EMPTY_TURN_UI_OUTCOME,
        }
      } finally {
        turnUiBudget.dispose()
      }
    }

    // Priority 3: Prepare Turn UI context (including unbound session sandbox creation) & check decision driver
    const turnUiContext = await prepareTurnUiContext(request, sessionId)
    const driverAvailable = await isAnyDecisionDriverAvailable({ strategy, customEndpoint })
    if (!driverAvailable) {
      return {
        skillDecision: routableSkills.length === 0
          ? {
              routeKind: 'two_stage',
              phase: 'none',
              driver: 'local',
              reasonCode: 'no_ready_dynamic_skills',
              mountedSkills: [],
              renderedSkills: [],
              forceZeroDuration: true,
            }
          : {
              routeKind: 'two_stage',
              phase: 'fail_open',
              driver: 'fallback',
              reasonCode: strategy === 'magpie_only' ? 'magpie_not_configured' : 'llm_unavailable',
              mountedSkills: [],
              renderedSkills: [],
              forceZeroDuration: true,
            },
        turnUiOutcome: EMPTY_TURN_UI_OUTCOME,
      }
    }

    // Priority 4: Substantive free-form turn — unified named parallel batch within shared <= 2,500ms budget
    const totalBudget = createDecisionBudget(totalTimeoutMs, parentSignal)
    let turnUiOutcome = EMPTY_TURN_UI_OUTCOME
    try {
      const batches = partitionSkillCatalogIntoBatches(routableSkills, stage1BatchSize)
      const sharedBatchBudgetMs = batches.length > 0
        ? Math.min(stage1TimeoutMs, totalBudget.remainingMs())
        : Math.min(turnUiTimeoutMs, totalBudget.remainingMs(), TURN_UI_ROUTING_TIMEOUT_MS)

      if (sharedBatchBudgetMs <= 0 || totalBudget.signal.aborted) {
        return {
          skillDecision: routableSkills.length === 0
            ? {
                routeKind: 'two_stage',
                phase: 'none',
                driver: 'local',
                reasonCode: 'no_ready_dynamic_skills',
                mountedSkills: [],
                renderedSkills: [],
                forceZeroDuration: true,
              }
            : {
                routeKind: 'two_stage',
                phase: 'fail_open',
                driver: 'fallback',
                reasonCode: 'timeout',
                mountedSkills: [],
                renderedSkills: [],
              },
          turnUiOutcome,
        }
      }

      const stage1BatchKeys = []
      const namedEntries = []
      for (let batchIndex = 0; batchIndex < batches.length; batchIndex += 1) {
        const key = `stage1:${batchIndex}`
        stage1BatchKeys.push(key)
        namedEntries.push({
          key,
          request: buildStage1BatchDecisionRequest({
            prompt,
            batch: batches[batchIndex],
            batchIndex,
            batchCount: batches.length,
            strategy,
            decisionModel,
            customEndpoint,
            fallbackModelOverride,
          }),
        })
      }

      const turnUiReq = buildTurnUiDecisionRequest({
        prompt,
        turnUiContext,
        strategy,
        decisionModel,
        customEndpoint,
        fallbackModelOverride,
        budgetMs: sharedBatchBudgetMs,
      })
      if (turnUiReq) {
        namedEntries.push({
          key: TURN_UI_BATCH_KEY,
          request: turnUiReq,
        })
      }

      const namedBatch = await executeNamedDecisionBatch(decisionClient, namedEntries, {
        totalTimeoutMs: sharedBatchBudgetMs,
        callTimeoutMs: sharedBatchBudgetMs,
        maxConcurrent,
        signal: totalBudget.signal,
        warmDiscovery: true,
      })

      const turnUiRes = namedBatch.responsesByKey.get(TURN_UI_BATCH_KEY)
      turnUiOutcome = resolveTurnUiOutcome(
        turnUiRes,
        turnUiContext,
      )

      if (routableSkills.length === 0) {
        const turnUiRan = Boolean(turnUiReq)
        const resolvedDriver = turnUiRan
          ? (turnUiRes?.ok && turnUiRes.driver ? turnUiRes.driver : (turnUiRes?.driver ?? 'fallback'))
          : 'local'
        return {
          skillDecision: {
            routeKind: 'two_stage',
            phase: 'none',
            driver: resolvedDriver,
            reasonCode: 'no_ready_dynamic_skills',
            mountedSkills: [],
            renderedSkills: [],
            forceZeroDuration: !turnUiRan,
          },
          turnUiOutcome,
        }
      }

      const stage1Results = stage1BatchKeys.map((key) => namedBatch.responsesByKey.get(key))
      const stage1SucceededCount = stage1Results.filter((r) => r && r.ok).length
      if (stage1SucceededCount === 0) {
        const firstReason = namedBatch.timedOut || totalBudget.isTimedOut()
          ? 'timeout'
          : (stage1Results.find((r) => r && r.reason_code)?.reason_code ?? 'stage1_failed')
        return {
          skillDecision: {
            routeKind: 'two_stage',
            phase: 'fail_open',
            driver: 'fallback',
            reasonCode: firstReason,
            mountedSkills: [],
            renderedSkills: [],
          },
          turnUiOutcome,
        }
      }

      const routableSkillMap = new Map(routableSkills.map((s) => [s.name, s]))
      const stage1Driver = stage1Results.find((r) => r && r.ok)?.driver ?? 'decisions'
      const candidateLists = stage1Results.map((res) => (
        res?.ok && Array.isArray(res.value?.candidates) ? res.value.candidates : []
      ))
      const topCandidates = aggregateStage1Candidates(candidateLists, stage1TopK)
      const topCandidateEntries = topCandidates
        .map((c) => routableSkillMap.get(c.name))
        .filter(Boolean)

      if (topCandidateEntries.length === 0) {
        return {
          skillDecision: {
            routeKind: 'two_stage',
            phase: 'none',
            driver: stage1Driver,
            reasonCode: 'stage1_no_match',
            mountedSkills: [],
            renderedSkills: [],
          },
          turnUiOutcome,
        }
      }

      const stage2BudgetMs = Math.min(stage2TimeoutMs, totalBudget.remainingMs())
      if (stage2BudgetMs <= 0 || totalBudget.signal.aborted) {
        return {
          skillDecision: {
            routeKind: 'two_stage',
            phase: 'fail_open',
            driver: 'fallback',
            reasonCode: 'timeout',
            mountedSkills: [],
            renderedSkills: [],
          },
          turnUiOutcome,
        }
      }

      const topAllowed = new Set(topCandidateEntries.map((s) => s.name))
      const stage2Res = await decisionClient.decide({
        strategy,
        ...(decisionModel ? { decisionModel } : {}),
        ...(customEndpoint ? { customEndpoint } : {}),
        ...(fallbackModelOverride ? { fallbackModelOverride } : {}),
        totalTimeoutMs: stage2BudgetMs,
        callTimeoutMs: stage2BudgetMs,
        maxInputBytes: DYNAMIC_SKILL_STAGE2_MAX_INPUT_BYTES,
        maxOutputTokens,
        signal: totalBudget.signal,
        decisions: {
          buildRequest: ({ model, maxInputBytes }) => buildStage2DecisionsRequest({
            model,
            prompt,
            candidates: topCandidateEntries,
            maxInputBytes,
          }),
          validate: (payload) => parseStage2DecisionResponse(payload, topAllowed),
        },
        systemone: {
          buildRequest: ({ model, maxInputBytes }) => buildStage2SystemOneRequest({
            model,
            prompt,
            candidates: topCandidateEntries,
            maxInputBytes,
          }),
          validate: (payload) => parseStage2DecisionResponse(payload, topAllowed),
        },
        llm: {
          buildPrompt: ({ maxInputBytes }) => buildStage2LlmPrompt({
            prompt,
            candidates: topCandidateEntries,
            maxInputBytes,
          }),
          validate: (parsedObj) => parseStage2LlmResponse(parsedObj, topAllowed),
        },
      })

      if (!stage2Res.ok) {
        const failReason = totalBudget.isTimedOut() || stage2Res.reason_code === 'timeout'
          ? 'timeout'
          : stage2Res.reason_code
        return {
          skillDecision: {
            routeKind: 'two_stage',
            phase: 'fail_open',
            driver: 'fallback',
            reasonCode: failReason,
            mountedSkills: [],
            renderedSkills: [],
          },
          turnUiOutcome,
        }
      }

      const selectedNames = Array.isArray(stage2Res.value?.skills) ? stage2Res.value.skills : []
      if (selectedNames.length === 0) {
        const hadHallucination = stage2Res.value?.hadUnrecognizedSelection === true
        return {
          skillDecision: {
            routeKind: 'two_stage',
            phase: hadHallucination ? 'fail_open' : 'none',
            driver: hadHallucination ? 'fallback' : stage2Res.driver,
            reasonCode: hadHallucination ? 'hallucinated_skill_filtered' : 'no_relevant_skill',
            mountedSkills: [],
            renderedSkills: [],
          },
          turnUiOutcome,
        }
      }

      const { renderedSkills, mountedSummaries } = await loadRenderedSkills(
        selectedNames,
        routableSkillMap,
        { registry, cwd, signal: parentSignal },
      )
      if (mountedSummaries.length === 0) {
        return {
          skillDecision: {
            routeKind: 'two_stage',
            phase: 'fail_open',
            driver: 'fallback',
            reasonCode: 'skill_content_unreadable',
            mountedSkills: [],
            renderedSkills: [],
          },
          turnUiOutcome,
        }
      }

      return {
        skillDecision: {
          routeKind: 'two_stage',
          phase: 'mounted',
          driver: stage2Res.driver,
          reasonCode: 'ok',
          mountedSkills: mountedSummaries,
          renderedSkills,
        },
        turnUiOutcome,
      }
    } catch {
      return {
        skillDecision: {
          routeKind: 'two_stage',
          phase: 'fail_open',
          driver: 'fallback',
          reasonCode: totalBudget.isTimedOut() ? 'timeout' : 'internal_error',
          mountedSkills: [],
          renderedSkills: [],
        },
        turnUiOutcome,
      }
    } finally {
      totalBudget.dispose()
    }
  }

  async function mountForTurnInternal(rawRequest = {}, { stage = true, recordAudit = true } = {}) {
    const startedAt = Date.now()
    const request = isPlainObject(rawRequest) ? rawRequest : {}
    const rawPreset = typeof request.agentPreset === 'string' && request.agentPreset.trim()
      ? request.agentPreset.trim()
      : 'standard'
    const prompt = typeof request.prompt === 'string' ? request.prompt : ''
    const sessionId = typeof request.sessionId === 'string' && request.sessionId.trim() ? request.sessionId.trim() : null
    const turnKey = typeof request.turnKey === 'string' && request.turnKey.trim() ? request.turnKey.trim() : null
    const strategy = typeof request.strategy === 'string' && request.strategy.trim() ? request.strategy.trim() : defaultStrategy
    const decisionModel = typeof request.decisionModel === 'string' && request.decisionModel.trim() ? request.decisionModel.trim() : undefined
    const customEndpoint = typeof request.customEndpoint === 'string' && request.customEndpoint.trim() ? request.customEndpoint.trim() : undefined
    const fallbackModelOverride = request.fallbackModelOverride
    const parentSignal = request.signal ?? undefined

    const { skillDecision, turnUiOutcome } = await evaluatePreTurnRouting({
      request,
      rawPreset,
      prompt,
      sessionId,
      strategy,
      decisionModel,
      customEndpoint,
      fallbackModelOverride,
      parentSignal,
    })

    // Single outcome finalizer for all routing branches, staging, and redacted audit logging.
    return finalizeOutcome({
      agentPreset: rawPreset,
      ...skillDecision,
      ...turnUiOutcome,
      startedAt,
      sessionId,
      turnKey,
      prompt,
      stage,
      recordAudit,
    })
  }

  async function mountForTurn(request = {}) {
    try {
      const outcome = await mountForTurnInternal(request, { stage: true, recordAudit: true })
      return outcome.result
    } catch {
      const preset = typeof request?.agentPreset === 'string' && request.agentPreset.trim()
        ? request.agentPreset.trim()
        : 'standard'
      return {
        ok: true,
        phase: 'fail_open',
        routeKind: 'two_stage',
        agentPreset: preset,
        mountedSkills: [],
        decisionDurationMs: 0,
        reasonCode: 'internal_error',
        driver: 'fallback',
      }
    }
  }

  /**
   * Build the unified `agent/pre-step` waterfall handler across standard/built-in presets.
   * Consumes one-shot staged turn injections when present (avoiding double-deciding)
   * or resolves dynamically on direct headless turns, injecting `<skill_content>`
   * (`source.kind: 'skill-invocation'`) and transient `<turn_ui_hint>`
   * (`source.kind: 'phytory-turn-ui-hint'`) without mutating original user messages,
   * static `ctx.systemPrompt`, or calling `ctx.skills.invalidate()`.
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

      let renderedSkills = []
      let renderedTurnUiHint = null

      try {
        const staged = stagingStore.consume({
          presetId: effectivePresetId,
          sessionId,
          turnKey,
          promptText,
        })
        if (staged) {
          renderedSkills = Array.isArray(staged.renderedSkills) ? staged.renderedSkills : []
          renderedTurnUiHint = typeof staged.renderedTurnUiHint === 'string' && staged.renderedTurnUiHint
            ? staged.renderedTurnUiHint
            : null
        } else {
          let cwd = null
          const workingDir = safeService(ctx, 'workingDirectory')
          if (workingDir && typeof workingDir.ensure === 'function' && agent) {
            try {
              cwd = await workingDir.ensure(agent, signal)
            } catch {
              cwd = null
            }
          }
          const workspaceSignals = detectGitWorkspaceSignals(cwd)
          const outcome = await mountForTurnInternal(
            {
              agentPreset: effectivePresetId,
              prompt: promptText,
              sessionId,
              turnKey,
              ...(cwd ? { cwd } : {}),
              workspaceSignals,
              signal,
            },
            { stage: false, recordAudit: true },
          )
          renderedSkills = outcome.renderedSkills
          renderedTurnUiHint = outcome.renderedTurnUiHint ?? null
        }
      } catch {
        // Strict fail-open: never block step execution on pre-turn routing errors.
        return decision
      }

      const existingMessages = Array.isArray(decision.messages) ? decision.messages : []
      const alreadyInjectedNames = new Set(
        existingMessages
          .filter((msg) => msg?.source?.kind === 'skill-invocation' && typeof msg?.source?.name === 'string')
          .map((msg) => msg.source.name),
      )
      const alreadyHasTurnUiHint = existingMessages.some(
        (msg) => msg?.source?.kind === TURN_UI_HINT_SOURCE_KIND,
      )

      const injections = []
      for (const item of renderedSkills) {
        if (!item || typeof item.name !== 'string' || typeof item.text !== 'string') continue
        if (alreadyInjectedNames.has(item.name)) continue
        alreadyInjectedNames.add(item.name)
        injections.push(createUserMessageFn({
          content: [{ type: 'text', text: item.text }],
          source: {
            kind: 'skill-invocation',
            name: item.name,
            form: 'instructions',
          },
        }))
      }
      if (renderedTurnUiHint && !alreadyHasTurnUiHint) {
        injections.push(createUserMessageFn({
          content: [{ type: 'text', text: renderedTurnUiHint }],
          source: {
            kind: TURN_UI_HINT_SOURCE_KIND,
            form: 'advisory',
          },
        }))
      }

      if (injections.length === 0) return decision
      return {
        ...decision,
        messages: [...existingMessages, ...injections],
      }
    }
  }

  return {
    mountForTurn,
    mountForTurnInternal,
    createPreStepHandler,
    ensureUnboundSessionSandboxRoot,
    consumeStagedInjection: (query) => stagingStore.consume(query),
    stagedCount: () => stagingStore.size(),
    clearStaged: () => stagingStore.clear(),
    readAuditEntries: (limit) => auditStore.readRecent(limit),
    auditFilePath: auditStore.filePath,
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
  if (body.workspaceSignals !== undefined && !Array.isArray(body.workspaceSignals)) {
    fail(400, 'workspaceSignals must be an array of strings')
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
  return {
    agentPreset: typeof body.agentPreset === 'string' && body.agentPreset.trim() ? body.agentPreset.trim() : 'standard',
    prompt: typeof body.prompt === 'string' ? body.prompt : '',
    ...(typeof body.sessionId === 'string' && body.sessionId.trim() ? { sessionId: body.sessionId.trim() } : {}),
    ...(typeof body.turnKey === 'string' && body.turnKey.trim() ? { turnKey: body.turnKey.trim() } : {}),
    ...(typeof body.workspaceId === 'string' && body.workspaceId.trim() ? { workspaceId: body.workspaceId.trim() } : {}),
    ...(Array.isArray(body.workspaceSignals) ? { workspaceSignals: body.workspaceSignals } : {}),
    ...(Array.isArray(body.activeStageViews) ? { activeStageViews: body.activeStageViews } : {}),
    ...(typeof body.focusedStageViewId === 'string' && body.focusedStageViewId.trim()
      ? { focusedStageViewId: body.focusedStageViewId.trim() }
      : {}),
    ...(typeof body.citedStageViewId === 'string' && body.citedStageViewId.trim()
      ? { citedStageViewId: body.citedStageViewId.trim() }
      : {}),
    ...(typeof body.strategy === 'string' ? { strategy: body.strategy } : {}),
    ...(typeof body.decisionModel === 'string' ? { decisionModel: body.decisionModel } : {}),
    ...(typeof body.customEndpoint === 'string' ? { customEndpoint: body.customEndpoint } : {}),
    ...(body.fallbackModelOverride !== undefined ? { fallbackModelOverride: body.fallbackModelOverride } : {}),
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
        path: DYNAMIC_SKILL_AUDIT_PATH,
        methods: ['GET'],
        label: 'skills: redacted audit',
        webServerLabel: 'workbench dynamic skill audit',
        async handle({ searchParams }) {
          const rawLimit = searchParams.get('limit')
          const limit = rawLimit !== null ? Number(rawLimit) : 50
          const entries = await service.readAuditEntries(limit)
          return { ok: true, entries }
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
        phase: 'fail_open',
        routeKind: 'two_stage',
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
 * Register the unified host Pre-Turn Router service (Dynamic Skill Mounting +
 * System One `<turn_ui_hint>` routing), single `agent/pre-step` injector, and
 * HTTP endpoints on `dsh`:
 *   - `POST /thoughtdag/api/domain-skills/mount` (and `/api/domain-skills/mount`)
 *   - `GET  /thoughtdag/api/domain-skills/audit` (and `/api/domain-skills/audit`)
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
