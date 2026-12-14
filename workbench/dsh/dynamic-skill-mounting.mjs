/**
 * Generalized Host Dual-Driver Dynamic Skill Mounting service, one-shot turn
 * injection staging, atomic `0o600` redacted JSONL audit log, and HTTP routes
 * (`POST /thoughtdag/api/domain-skills/mount`, `GET /thoughtdag/api/domain-skills/audit`)
 * across built-in execution presets (`standard`, `ptc`, `minimal`, `cordis`)
 * (ADR-0018 / ADR-0019 / ADR-0034, Ticket #248).
 *
 * Strict invariants:
 *   - Discovers candidate skills from workspace/user `.dsh/skills/`, native Cordis
 *     `ctx.skills` providers, and optional `config.dynamicSkills` without requiring any
 *     `.phytorypack` or `Domain Mode` preset gate.
 *   - Routing precedence:
 *       1. Explicit `/<kebab-name>` -> 0ms local load (or 0ms passthrough for methodology slash workflows)
 *       2. Greeting / ultra-short acknowledgment -> 0ms local skip
 *       3. Empty eligible dynamic/research-action skill pool -> 0ms `none` (zero external calls)
 *       4. Substantive free-form prompt -> Stage-1 parallel flat batches (~120 items, 2,500ms) ->
 *          Top-5 Stage-2 full description refinement (0–3 skills, 2,000ms), hard 4,500ms total budget
 *   - Reuses shared dual-driver client (`./dual-driver-decision.mjs`) with strict fail-open.
 *   - Per-turn `<skill_content>` injection strictly via `agent/pre-step`
 *     `source: { kind: 'skill-invocation', ... }` without mutating user prompt text,
 *     Output Citation truth source, or calling `ctx.skills.invalidate()`.
 *   - Atomic `0o600` JSONL audit log strictly allowlisting 8 non-sensitive metadata fields.
 */
import { createHash, randomUUID } from 'node:crypto'
import { basename, dirname, isAbsolute, resolve } from 'node:path'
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
  SYMLINK_POLICIES,
  readConfinedFile,
} from '../../packages/workbench-protocols/src/hardened-local-fs.mjs'
import {
  EXCLUDED_UPSTREAM_MISC_SKILLS,
  RETIRED_SKILL_NAMES,
  getPhytorySkillMetadata,
} from '../../packages/workbench-protocols/src/phytory-skills-catalog.mjs'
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

export { DYNAMIC_SKILL_AUDIT_PATH, DYNAMIC_SKILL_MOUNT_PATH }

const MAX_REQUEST_BODY_BYTES = 64 * 1024
const DEFAULT_MAX_AUDIT_EVENTS = 500
const DEFAULT_STAGING_TTL_MS = 120_000
const DEFAULT_MAX_STAGED_ENTRIES = 512
const DEFAULT_MAX_CONCURRENT = 8
const DEFAULT_MAX_OUTPUT_TOKENS = 384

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

// --- Atomic 0o600 redacted JSONL audit log ---

function defaultAuditFilePath(config = {}) {
  return resolveDefaultAuditFilePath(config, 'dynamic-skills', 'audit.jsonl')
}

// --- One-shot bounded staging store for pre-mounted turns ---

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

// --- Core Host Service Factory ---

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
  const enableTurnUiRouting = config.enableTurnUiRouting !== false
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

    return { registry, slashEligibleMap, routableSkills }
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

  function buildTurnUiDecisionRequest({
    prompt,
    normalizedStageViews,
    focusedStageViewId,
    strategy,
    decisionModel,
    customEndpoint,
    fallbackModelOverride,
    budgetMs,
  }) {
    return {
      strategy,
      ...(decisionModel ? { decisionModel } : {}),
      ...(customEndpoint ? { customEndpoint } : {}),
      ...(fallbackModelOverride ? { fallbackModelOverride } : {}),
      totalTimeoutMs: budgetMs,
      callTimeoutMs: budgetMs,
      maxInputBytes: TURN_UI_ROUTING_MAX_INPUT_BYTES,
      maxOutputTokens,
      decisions: {
        buildRequest: ({ model, maxInputBytes }) => buildTurnUiDecisionsRequest({
          model,
          prompt,
          activeStageViews: normalizedStageViews,
          focusedStageViewId,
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
          maxInputBytes,
        }),
        validate: (payload) => parseTurnUiDecisionResponse(payload, normalizedStageViews),
      },
      llm: {
        buildPrompt: ({ maxInputBytes }) => buildTurnUiLlmPrompt({
          prompt,
          activeStageViews: normalizedStageViews,
          focusedStageViewId,
          maxInputBytes,
        }),
        validate: (parsedObj) => parseTurnUiLlmResponse(parsedObj, normalizedStageViews),
      },
    }
  }

  function resolveTurnUiOutcome(turnUiRes, normalizedStageViews) {
    if (!turnUiRes || !turnUiRes.ok || !turnUiRes.value) {
      return { turnUiHint: null, renderedTurnUiHint: null }
    }
    const decision = turnUiRes.value
    const matchedView = decision.target?.mode === 'edit'
      ? (normalizedStageViews.find((v) => v.viewId === decision.target.viewId) ?? null)
      : null
    let rendered = null
    try {
      const text = renderTurnUiHintFn(decision, matchedView)
      rendered = typeof text === 'string' && text.trim() ? text : null
    } catch {
      rendered = null
    }
    return {
      turnUiHint: decision,
      renderedTurnUiHint: rendered,
    }
  }

  async function finalizeOutcome({
    agentPreset,
    routeKind,
    phase,
    driver,
    reasonCode,
    mountedSkills,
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
      || routeKind === 'explicit_slash'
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

    // --- Priority 1 (early fast check): Greeting / ultra-short acknowledgment -> 0ms local skip ---
    const slashNames = extractExplicitSlashSkillNames(prompt)
    if (slashNames.length === 0 && isGreetingOrUltraShortAck(prompt)) {
      return finalizeOutcome({
        agentPreset: rawPreset,
        routeKind: 'local_skip',
        phase: 'skipped',
        driver: 'local',
        reasonCode: 'greeting_or_short_ack',
        mountedSkills: [],
        startedAt,
        sessionId,
        turnKey,
        prompt,
        stage,
        recordAudit,
      })
    }

    const cwd = resolveEffectiveCwd(request)
    const workspaceSignals = resolveEffectiveSignals(request, cwd)
    const { registry, slashEligibleMap, routableSkills } = await discoverCandidateSkills({
      presetId: rawPreset,
      sessionId,
      cwd,
      workspaceSignals,
      signal: parentSignal,
    })

    // --- Priority 2: Explicit `/<kebab-name>` -> 0ms skip decision engine ---
    if (slashNames.length > 0) {
      const matchedSlashNames = slashNames
        .filter((name) => slashEligibleMap.has(name))
        .slice(0, DYNAMIC_SKILL_MAX_MOUNTED)
      if (matchedSlashNames.length > 0) {
        const { renderedSkills, mountedSummaries } = await loadRenderedSkills(
          matchedSlashNames,
          slashEligibleMap,
          { registry, cwd, signal: parentSignal },
        )
        return finalizeOutcome({
          agentPreset: rawPreset,
          routeKind: 'explicit_slash',
          phase: mountedSummaries.length > 0 ? 'mounted' : 'skipped',
          driver: 'local',
          reasonCode: mountedSummaries.length > 0 ? 'explicit_slash' : 'explicit_slash_unreadable',
          mountedSkills: mountedSummaries,
          renderedSkills,
          startedAt,
          sessionId,
          turnKey,
          prompt,
          stage,
          recordAudit,
        })
      }

      return finalizeOutcome({
        agentPreset: rawPreset,
        routeKind: 'explicit_slash',
        phase: 'skipped',
        driver: 'local',
        reasonCode: 'explicit_slash_passthrough',
        mountedSkills: [],
        startedAt,
        sessionId,
        turnKey,
        prompt,
        stage,
        recordAudit,
      })
    }

    // --- Priority 3: Substantive free-form prompt without configured decision driver -> 0ms fail-open ---
    const normalizedStageViews = normalizeActiveStageViews(request.activeStageViews, {
      focusedStageViewId: request.focusedStageViewId,
    })
    const focusedStageViewId = normalizedStageViews.find((v) => v.focused)?.viewId ?? null
    const driverAvailable = await isAnyDecisionDriverAvailable({ strategy, customEndpoint })

    if (!driverAvailable) {
      if (routableSkills.length === 0) {
        return finalizeOutcome({
          agentPreset: rawPreset,
          routeKind: 'two_stage',
          phase: 'none',
          driver: 'local',
          reasonCode: 'no_ready_dynamic_skills',
          mountedSkills: [],
          startedAt,
          forceZeroDuration: true,
          sessionId,
          turnKey,
          prompt,
          stage,
          recordAudit,
        })
      }
      return finalizeOutcome({
        agentPreset: rawPreset,
        routeKind: 'two_stage',
        phase: 'fail_open',
        driver: 'fallback',
        reasonCode: strategy === 'magpie_only' ? 'magpie_not_configured' : 'llm_unavailable',
        mountedSkills: [],
        startedAt,
        forceZeroDuration: true,
        sessionId,
        turnKey,
        prompt,
        stage,
        recordAudit,
      })
    }

    // --- Priority 3b: Empty eligible dynamic skill pool -> run <= 2,500ms fail-open System One UI Router ---
    if (routableSkills.length === 0) {
      let turnUiHint = null
      let renderedTurnUiHint = null
      if (enableTurnUiRouting) {
        const uiBudget = createDecisionBudget(
          Math.min(turnUiTimeoutMs, totalTimeoutMs, TURN_UI_ROUTING_TIMEOUT_MS),
          parentSignal,
        )
        try {
          const uiRem = uiBudget.remainingMs()
          if (uiRem > 0 && !uiBudget.signal.aborted) {
            const uiReq = buildTurnUiDecisionRequest({
              prompt,
              normalizedStageViews,
              focusedStageViewId,
              strategy,
              decisionModel,
              customEndpoint,
              fallbackModelOverride,
              budgetMs: uiRem,
            })
            const uiRes = await decisionClient.decide({
              ...uiReq,
              signal: uiBudget.signal,
            })
            const resolvedUi = resolveTurnUiOutcome(uiRes, normalizedStageViews)
            turnUiHint = resolvedUi.turnUiHint
            renderedTurnUiHint = resolvedUi.renderedTurnUiHint
          }
        } catch {
          turnUiHint = null
          renderedTurnUiHint = null
        } finally {
          uiBudget.dispose()
        }
      }

      return finalizeOutcome({
        agentPreset: rawPreset,
        routeKind: 'two_stage',
        phase: 'none',
        driver: 'local',
        reasonCode: 'no_ready_dynamic_skills',
        mountedSkills: [],
        turnUiHint,
        renderedTurnUiHint,
        startedAt,
        forceZeroDuration: true,
        sessionId,
        turnKey,
        prompt,
        stage,
        recordAudit,
      })
    }

    const routableSkillMap = new Map(routableSkills.map((s) => [s.name, s]))

    // --- Priority 4: Free-form Natural Language Prompt (Parallel Stage-1 + System One Turn UI Routing) ---
    const totalBudget = createDecisionBudget(totalTimeoutMs, parentSignal)
    let turnUiHint = null
    let renderedTurnUiHint = null
    try {
      const batches = partitionSkillCatalogIntoBatches(routableSkills, stage1BatchSize)
      const stage1BudgetMs = Math.min(stage1TimeoutMs, totalBudget.remainingMs())
      if (stage1BudgetMs <= 0 || totalBudget.signal.aborted) {
        return finalizeOutcome({
          agentPreset: rawPreset,
          routeKind: 'two_stage',
          phase: 'fail_open',
          driver: 'fallback',
          reasonCode: 'timeout',
          mountedSkills: [],
          startedAt,
          sessionId,
          turnKey,
          prompt,
          stage,
          recordAudit,
        })
      }

      const stage1Requests = batches.map((batch, batchIndex) => {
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
              batchCount: batches.length,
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
              batchCount: batches.length,
              maxInputBytes,
            }),
            validate: (payload) => parseStage1DecisionResponse(payload, batchAllowed),
          },
          llm: {
            buildPrompt: ({ maxInputBytes }) => buildStage1LlmPrompt({
              prompt,
              batch,
              batchIndex,
              batchCount: batches.length,
              maxInputBytes,
            }),
            validate: (parsedObj) => parseStage1LlmResponse(parsedObj, batchAllowed),
          },
        }
      })

      const uiBudgetMs = Math.min(turnUiTimeoutMs, stage1BudgetMs, TURN_UI_ROUTING_TIMEOUT_MS)
      const turnUiReq = enableTurnUiRouting && uiBudgetMs > 0
        ? buildTurnUiDecisionRequest({
            prompt,
            normalizedStageViews,
            focusedStageViewId,
            strategy,
            decisionModel,
            customEndpoint,
            fallbackModelOverride,
            budgetMs: uiBudgetMs,
          })
        : null
      const combinedRequests = turnUiReq ? [...stage1Requests, turnUiReq] : stage1Requests

      const combinedBatchRes = await decisionClient.decideBatch(combinedRequests, {
        totalTimeoutMs: stage1BudgetMs,
        callTimeoutMs: stage1BudgetMs,
        concurrency: Math.min(combinedRequests.length, maxConcurrent),
        signal: totalBudget.signal,
        warmDiscovery: true,
      })

      const stage1Results = combinedBatchRes.results.slice(0, stage1Requests.length)
      const stage1SucceededCount = stage1Results.filter((r) => r && r.ok).length
      if (turnUiReq) {
        const resolvedUi = resolveTurnUiOutcome(combinedBatchRes.results[stage1Requests.length], normalizedStageViews)
        turnUiHint = resolvedUi.turnUiHint
        renderedTurnUiHint = resolvedUi.renderedTurnUiHint
      }

      if (stage1SucceededCount === 0) {
        const firstReason = combinedBatchRes.timedOut || totalBudget.isTimedOut()
          ? 'timeout'
          : (stage1Results.find((r) => r && r.reason_code)?.reason_code ?? 'stage1_failed')
        return finalizeOutcome({
          agentPreset: rawPreset,
          routeKind: 'two_stage',
          phase: 'fail_open',
          driver: 'fallback',
          reasonCode: firstReason,
          mountedSkills: [],
          turnUiHint,
          renderedTurnUiHint,
          startedAt,
          sessionId,
          turnKey,
          prompt,
          stage,
          recordAudit,
        })
      }

      const stage1Driver = stage1Results.find((r) => r.ok)?.driver ?? 'decisions'
      const candidateLists = stage1Results.map((res) => (
        res.ok && Array.isArray(res.value?.candidates) ? res.value.candidates : []
      ))
      const topCandidates = aggregateStage1Candidates(candidateLists, stage1TopK)
      const topCandidateEntries = topCandidates
        .map((c) => routableSkillMap.get(c.name))
        .filter(Boolean)

      if (topCandidateEntries.length === 0) {
        return finalizeOutcome({
          agentPreset: rawPreset,
          routeKind: 'two_stage',
          phase: 'none',
          driver: stage1Driver,
          reasonCode: 'stage1_no_match',
          mountedSkills: [],
          turnUiHint,
          renderedTurnUiHint,
          startedAt,
          sessionId,
          turnKey,
          prompt,
          stage,
          recordAudit,
        })
      }

      const stage2BudgetMs = Math.min(stage2TimeoutMs, totalBudget.remainingMs())
      if (stage2BudgetMs <= 0 || totalBudget.signal.aborted) {
        return finalizeOutcome({
          agentPreset: rawPreset,
          routeKind: 'two_stage',
          phase: 'fail_open',
          driver: 'fallback',
          reasonCode: 'timeout',
          mountedSkills: [],
          turnUiHint,
          renderedTurnUiHint,
          startedAt,
          sessionId,
          turnKey,
          prompt,
          stage,
          recordAudit,
        })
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
        return finalizeOutcome({
          agentPreset: rawPreset,
          routeKind: 'two_stage',
          phase: 'fail_open',
          driver: 'fallback',
          reasonCode: failReason,
          mountedSkills: [],
          turnUiHint,
          renderedTurnUiHint,
          startedAt,
          sessionId,
          turnKey,
          prompt,
          stage,
          recordAudit,
        })
      }

      const selectedNames = Array.isArray(stage2Res.value?.skills) ? stage2Res.value.skills : []
      if (selectedNames.length === 0) {
        const hadHallucination = stage2Res.value?.hadUnrecognizedSelection === true
        return finalizeOutcome({
          agentPreset: rawPreset,
          routeKind: 'two_stage',
          phase: hadHallucination ? 'fail_open' : 'none',
          driver: hadHallucination ? 'fallback' : stage2Res.driver,
          reasonCode: hadHallucination ? 'hallucinated_skill_filtered' : 'no_relevant_skill',
          mountedSkills: [],
          turnUiHint,
          renderedTurnUiHint,
          startedAt,
          sessionId,
          turnKey,
          prompt,
          stage,
          recordAudit,
        })
      }

      const { renderedSkills, mountedSummaries } = await loadRenderedSkills(
        selectedNames,
        routableSkillMap,
        { registry, cwd, signal: parentSignal },
      )
      if (mountedSummaries.length === 0) {
        return finalizeOutcome({
          agentPreset: rawPreset,
          routeKind: 'two_stage',
          phase: 'fail_open',
          driver: 'fallback',
          reasonCode: 'skill_content_unreadable',
          mountedSkills: [],
          turnUiHint,
          renderedTurnUiHint,
          startedAt,
          sessionId,
          turnKey,
          prompt,
          stage,
          recordAudit,
        })
      }

      return finalizeOutcome({
        agentPreset: rawPreset,
        routeKind: 'two_stage',
        phase: 'mounted',
        driver: stage2Res.driver,
        reasonCode: 'ok',
        mountedSkills: mountedSummaries,
        renderedSkills,
        turnUiHint,
        renderedTurnUiHint,
        startedAt,
        sessionId,
        turnKey,
        prompt,
        stage,
        recordAudit,
      })
    } catch {
      return finalizeOutcome({
        agentPreset: rawPreset,
        routeKind: 'two_stage',
        phase: 'fail_open',
        driver: 'fallback',
        reasonCode: totalBudget.isTimedOut() ? 'timeout' : 'internal_error',
        mountedSkills: [],
        turnUiHint,
        renderedTurnUiHint,
        startedAt,
        sessionId,
        turnKey,
        prompt,
        stage,
        recordAudit,
      })
    } finally {
      totalBudget.dispose()
    }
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
   * Build an `agent/pre-step` waterfall handler across standard/built-in presets.
   * Consumes one-shot staged turn injections when present (avoiding double-deciding)
   * or resolves dynamically on direct headless turns, injecting `<skill_content>`
   * messages strictly with `source: { kind: 'skill-invocation', ... }` without
   * mutating original user messages or calling `ctx.skills.invalidate()`.
   */
  function createPreStepHandler({ presetId = null } = {}) {
    const fixedPresetId = typeof presetId === 'string' && presetId.trim() ? presetId.trim() : null
    return async function handleDynamicSkillPreStep({ agent, messages, signal }, next) {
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
        // Strict fail-open: never block step execution on dynamic mounting errors.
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
    consumeStagedInjection: (query) => stagingStore.consume(query),
    stagedCount: () => stagingStore.size(),
    clearStaged: () => stagingStore.clear(),
    readAuditEntries: (limit) => auditStore.readRecent(limit),
    auditFilePath: auditStore.filePath,
  }
}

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
 * Register the generalized host Dynamic Skill Mounting service, `agent/pre-step`
 * one-shot `<skill_content>` injector, and HTTP endpoints on `dsh`:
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
