/**
 * Host-side Domain Mode Dynamic Skill Mounting service, one-shot turn injection
 * staging, atomic `0o600` redacted JSONL audit log, and HTTP routes
 * (`POST /thoughtdag/api/domain-skills/mount`, `GET /thoughtdag/api/domain-skills/audit`)
 * (ADR-0018 / ADR-0019, Ticket #163).
 *
 * Strict invariants:
 *   - Routing precedence:
 *       1. Explicit `/<kebab-name>` -> 0ms skip decision engine
 *       2. Builtin general preset (`standard`, `ptc`, `minimal`, `cordis`) or non-dynamic pack -> 0ms skip
 *       3. Greeting / ultra-short acknowledgment -> 0ms local skip
 *       4. Active Domain Quick Task (`quickTaskId`) -> skip Stage-1, guarantee `entrySkill`,
 *          narrow-pool `conditionalSkills` decision (<= 2,500ms, total <= 3 skills, retain `entrySkill` on fail-open)
 *       5. Free-form domain prompt -> Stage-1 parallel flat batches (~120 items, 2,500ms) ->
 *          Top-5 Stage-2 full description refinement (0–3 skills, 2,000ms), hard 4,500ms total budget
 *   - Reuses shared dual-driver client (`./dual-driver-decision.mjs`) with strict fail-open.
 *   - Zero-copy `SKILL.md` read via `readZeroCopyDomainSkill`, injected per-turn only via
 *     `agent/pre-step` `source: { kind: 'skill-invocation', ... }` without touching user prompt
 *     text, Output Citation truth source, or calling `ctx.skills.invalidate()`.
 *   - Atomic `0o600` JSONL audit log strictly allowlisting 8 non-sensitive metadata fields.
 */
import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { lstat, mkdir, open, readFile, rename, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import {
  DYNAMIC_SKILL_AUDIT_PATH,
  DYNAMIC_SKILL_MAX_MOUNTED,
  DYNAMIC_SKILL_MOUNT_PATH,
  DYNAMIC_SKILL_QUICK_TASK_MAX_INPUT_BYTES,
  DYNAMIC_SKILL_QUICK_TASK_TIMEOUT_MS,
  DYNAMIC_SKILL_STAGE1_BATCH_SIZE,
  DYNAMIC_SKILL_STAGE1_MAX_INPUT_BYTES,
  DYNAMIC_SKILL_STAGE1_TIMEOUT_MS,
  DYNAMIC_SKILL_STAGE1_TOP_K,
  DYNAMIC_SKILL_STAGE2_MAX_INPUT_BYTES,
  DYNAMIC_SKILL_STAGE2_TIMEOUT_MS,
  DYNAMIC_SKILL_TOTAL_TIMEOUT_MS,
  aggregateStage1Candidates,
  buildQuickTaskDecisionsRequest,
  buildQuickTaskLlmPrompt,
  buildQuickTaskSystemOneRequest,
  buildStage1DecisionsRequest,
  buildStage1LlmPrompt,
  buildStage1SystemOneRequest,
  buildStage2DecisionsRequest,
  buildStage2LlmPrompt,
  buildStage2SystemOneRequest,
  extractExplicitSlashSkillNames,
  isBuiltinGeneralPreset,
  isGreetingOrUltraShortAck,
  parseQuickTaskConditionalResponse,
  parseQuickTaskLlmResponse,
  parseStage1DecisionResponse,
  parseStage1LlmResponse,
  parseStage2DecisionResponse,
  parseStage2LlmResponse,
  partitionSkillCatalogIntoBatches,
  renderDynamicSkillContent,
  renderQuickTaskGuidance,
  sanitizeDynamicSkillAuditEntry,
} from '../../packages/workbench-protocols/src/dynamic-skill-mounting-contract.mjs'
import { getSharedPackBindingsForPack } from './active-tasks-registry.mjs'
import {
  DOMAIN_PACK_SKILL_PROVIDER_NAME,
  getDomainModeEntryByPresetId,
  getDomainSkillIndexForPreset,
  getQuickTasksForPreset,
  readZeroCopyDomainSkill,
} from './domain-skill-registry.mjs'
import {
  createDecisionBudget,
  createDualDriverDecisionClient,
  sanitizeReasonCode,
} from './dual-driver-decision.mjs'
import {
  HostRouteError,
  failHostRoute as fail,
  fence,
  normalizeMountPrefix,
  readJsonBody as readHostJsonBody,
  safeService,
  sendJson as send,
  trustedHostSet,
} from './host-utils.mjs'

export { DYNAMIC_SKILL_AUDIT_PATH, DYNAMIC_SKILL_MOUNT_PATH }

const SHARED_SERVICE_SYMBOL = Symbol.for('phytory.dynamicSkillMountingService')
const MAX_REQUEST_BODY_BYTES = 64 * 1024
const DEFAULT_MAX_AUDIT_EVENTS = 500
const DEFAULT_STAGING_TTL_MS = 120_000
const DEFAULT_MAX_STAGED_ENTRIES = 512
const DEFAULT_MAX_CONCURRENT = 8
const DEFAULT_MAX_OUTPUT_TOKENS = 384

const auditLocks = new Map()

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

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

function detectGitWorkspaceSignals(cwd) {
  if (typeof cwd !== 'string' || !cwd.trim()) return []
  const signals = []
  try {
    if (existsSync(join(cwd, '.git'))) signals.push('git')
  } catch { /* ignore */ }
  return signals
}

function resolveWorkspaceCwd(ctx, { sessionId, workspaceId }) {
  if (sessionId) {
    const sessions = safeService(ctx, 'sessions')
    const live = typeof sessions?.get === 'function'
      ? sessions.get(sessionId)
      : (typeof sessions?.sessionOf === 'function' ? sessions.sessionOf(sessionId) : undefined)
    const candidate = live?.cwd ?? live?.workingDirectory ?? live?.meta?.cwd
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim()
  }
  if (workspaceId) {
    const registry = safeService(ctx, 'workspaceRegistry')
    const ws = typeof registry?.get === 'function' ? registry.get(workspaceId) : undefined
    if (typeof ws?.path === 'string' && ws.path.trim()) return ws.path.trim()
  }
  const workingDir = safeService(ctx, 'workingDirectory')
  if (typeof workingDir?.defaultDirectory === 'string' && workingDir.defaultDirectory.trim()) {
    return workingDir.defaultDirectory.trim()
  }
  return null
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

function toMountedSkillSummary(skill) {
  const subdomain = (typeof skill.groupLabel === 'string' && skill.groupLabel.trim())
    ? skill.groupLabel.trim()
    : (typeof skill.group === 'string' && skill.group.trim() ? skill.group.trim() : '')
  const summary = (typeof skill.routeSummary === 'string' && skill.routeSummary.trim())
    ? skill.routeSummary.trim()
    : (typeof skill.description === 'string' ? skill.description.trim().slice(0, 240) : '')
  return {
    id: skill.name,
    subdomain,
    packId: skill.packId,
    summary,
    ...(typeof skill.group === 'string' && skill.group.trim() ? { group: skill.group.trim() } : {}),
    ...(typeof skill.titleZh === 'string' && skill.titleZh.trim() ? { titleZh: skill.titleZh.trim() } : {}),
  }
}

// --- Shared host-scoped singleton accessors ---

export function getSharedDynamicSkillMountingService() {
  return globalThis[SHARED_SERVICE_SYMBOL] ?? null
}

export function setSharedDynamicSkillMountingService(service) {
  if (service) {
    globalThis[SHARED_SERVICE_SYMBOL] = service
  } else {
    delete globalThis[SHARED_SERVICE_SYMBOL]
  }
}

// --- Atomic 0o600 redacted JSONL audit log ---

async function withAuditLock(key, action) {
  const prev = auditLocks.get(key) ?? Promise.resolve()
  let release
  const done = new Promise((resolveDone) => { release = resolveDone })
  const tail = prev.then(() => done)
  auditLocks.set(key, tail)
  await prev
  try {
    return await action()
  } finally {
    release()
    if (auditLocks.get(key) === tail) auditLocks.delete(key)
  }
}

async function assertNoSymlinkFile(filePath) {
  const resolved = resolve(filePath)
  const parent = dirname(resolved)
  const parentStat = await lstat(parent).catch((err) => (err?.code === 'ENOENT' ? null : Promise.reject(err)))
  if (parentStat && (parentStat.isSymbolicLink() || !parentStat.isDirectory())) {
    throw new Error('unsafe audit directory')
  }
  const fileStat = await lstat(resolved).catch((err) => (err?.code === 'ENOENT' ? null : Promise.reject(err)))
  if (fileStat && (fileStat.isSymbolicLink() || !fileStat.isFile())) {
    throw new Error('unsafe audit file')
  }
  return resolved
}

function defaultAuditFilePath(config = {}) {
  if (typeof config.auditFile === 'string' && config.auditFile.trim()) {
    return resolve(config.auditFile.trim())
  }
  const baseDir = resolve(
    config.stateDir
    ?? process.env.PHYTORY_DATA_DIR
    ?? join(homedir(), '.phytory', 'data'),
  )
  return join(baseDir, 'dynamic-skills', 'audit.jsonl')
}

function createRedactedJsonlAuditStore({ filePath, maxEvents = DEFAULT_MAX_AUDIT_EVENTS }) {
  const resolvedPath = resolve(filePath)

  async function readLinesUnsafe() {
    try {
      await assertNoSymlinkFile(resolvedPath)
      const raw = await readFile(resolvedPath, 'utf8')
      const lines = raw.split('\n').filter((line) => line.trim() !== '')
      const out = []
      for (const line of lines) {
        try {
          const parsed = JSON.parse(line)
          if (isPlainObject(parsed)) {
            out.push(sanitizeDynamicSkillAuditEntry(parsed))
          }
        } catch { /* drop corrupt line */ }
      }
      return out.slice(-maxEvents)
    } catch {
      return []
    }
  }

  async function writeLinesAtomicUnsafe(entries) {
    const target = await assertNoSymlinkFile(resolvedPath)
    const parent = dirname(target)
    await mkdir(parent, { recursive: true, mode: 0o700 })
    const temporary = join(parent, `.${randomUUID()}.tmp`)
    const payload = entries.map((entry) => JSON.stringify(entry)).join('\n') + (entries.length > 0 ? '\n' : '')
    let handle
    try {
      handle = await open(temporary, 'wx', 0o600)
      await handle.chmod(0o600)
      await handle.writeFile(Buffer.from(payload, 'utf8'))
      await handle.sync()
      await handle.close()
      handle = undefined
      await rename(temporary, target)
    } finally {
      if (handle) await handle.close().catch(() => {})
      await unlink(temporary).catch(() => {})
    }
  }

  return {
    filePath: resolvedPath,
    async append(rawEntry) {
      const entry = sanitizeDynamicSkillAuditEntry(rawEntry)
      return withAuditLock(resolvedPath, async () => {
        try {
          const existing = await readLinesUnsafe()
          existing.push(entry)
          const bounded = existing.slice(-maxEvents)
          await writeLinesAtomicUnsafe(bounded)
        } catch {
          // Strict fail-open: audit disk error must never block or fail turn routing.
        }
        return entry
      })
    },
    async readRecent(limit = 50) {
      const boundedLimit = toPositiveInt(limit, 50, maxEvents)
      return withAuditLock(resolvedPath, async () => {
        const entries = await readLinesUnsafe()
        return entries.slice(-boundedLimit)
      })
    },
  }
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

  return {
    size: () => entries.size,
    stage({ presetId, sessionId, turnKey, promptHash, renderedSkills, quickTaskGuidance, result }) {
      const now = Date.now()
      prune(now)
      const token = randomUUID()
      const record = {
        token,
        presetId,
        sessionId: sessionId || null,
        turnKey: turnKey || null,
        promptHash,
        renderedSkills,
        quickTaskGuidance,
        result,
        createdAt: now,
        expiresAt: now + ttlMs,
      }
      entries.set(token, record)
      return token
    },
    consume({ presetId, sessionId = null, turnKey = null, promptText = '' }) {
      const now = Date.now()
      prune(now)
      const promptHash = hashPrompt(promptText)
      const all = [...entries.values()].filter((rec) => rec.presetId === presetId)
      if (all.length === 0) return null

      let matched = null
      // 1. Exact (presetId, sessionId, turnKey) match when both sides share turnKey.
      if (sessionId && turnKey) {
        matched = all.find((rec) => rec.sessionId === sessionId && rec.turnKey === turnKey) ?? null
      }
      // 2. Exact (presetId, turnKey) match when staged before sessionId existed.
      if (!matched && turnKey) {
        matched = all.find((rec) => rec.sessionId === null && rec.turnKey === turnKey) ?? null
      }
      // 3. Fallback by (presetId, sessionId, promptHash) when turnKey was omitted on /mount (rec.turnKey === null)
      //    or absent in pre-step.
      if (!matched && sessionId) {
        matched = all.find((rec) => (
          rec.sessionId === sessionId
          && rec.promptHash === promptHash
          && (rec.turnKey === null || !turnKey || rec.turnKey === turnKey)
        )) ?? null
      }
      // 4. Fallback for brand-new sessions created immediately after /mount (rec.sessionId === null)
      //    matching (presetId, promptHash) when rec.turnKey === null (or absent in pre-step).
      if (!matched) {
        matched = all.find((rec) => (
          rec.sessionId === null
          && rec.promptHash === promptHash
          && (rec.turnKey === null || !turnKey || rec.turnKey === turnKey)
        )) ?? null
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
  const quickTaskTimeoutMs = toPositiveInt(config.quickTaskTimeoutMs, DYNAMIC_SKILL_QUICK_TASK_TIMEOUT_MS, 30_000)
  const maxConcurrent = toPositiveInt(config.maxConcurrent, DEFAULT_MAX_CONCURRENT, 32)
  const maxOutputTokens = toPositiveInt(config.maxOutputTokens, DEFAULT_MAX_OUTPUT_TOKENS, 1024)
  const maxAuditEvents = toPositiveInt(config.maxAuditEvents, DEFAULT_MAX_AUDIT_EVENTS, 2000)
  const stagingTtlMs = toPositiveInt(config.stagingTtlMs, DEFAULT_STAGING_TTL_MS, 600_000)
  const defaultStrategy = typeof config.strategy === 'string' && config.strategy.trim() ? config.strategy.trim() : 'auto'
  const renderSkillFn = typeof config.renderSkillContent === 'function'
    ? config.renderSkillContent
    : renderDynamicSkillContent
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
  })

  const stagingStore = createStagingStore({
    ttlMs: stagingTtlMs,
    maxEntries: DEFAULT_MAX_STAGED_ENTRIES,
  })

  function resolveBindingsGetter() {
    if (typeof config.getBindingsForPack === 'function') {
      return config.getBindingsForPack
    }
    const sidecarsSvc = safeService(ctx, 'phytorySidecars')
    return (packId) => {
      if (config?.domainPackBindings && isPlainObject(config.domainPackBindings) && Object.hasOwn(config.domainPackBindings, packId)) {
        return config.domainPackBindings[packId] || {}
      }
      if (sidecarsSvc && typeof sidecarsSvc.getBindings === 'function') {
        return sidecarsSvc.getBindings(packId)
      }
      return getSharedPackBindingsForPack(packId)
    }
  }

  async function loadZeroCopyRenderedSkills(selectedNames, domainRecord, readySkillMap, signal) {
    const renderedSkills = []
    const mountedSummaries = []
    const seen = new Set()

    for (const rawName of selectedNames) {
      if (typeof rawName !== 'string') continue
      const name = rawName.trim()
      if (!name || seen.has(name)) continue
      const indexed = readySkillMap.get(name)
      if (!indexed) continue
      seen.add(name)

      const entryWithRoot = {
        ...indexed,
        packVersionDir: domainRecord.packVersionDir,
      }
      let loaded
      try {
        loaded = await readZeroCopyDomainSkill(entryWithRoot, { signal })
      } catch {
        loaded = undefined
      }
      if (!loaded) continue

      const rendered = renderSkillFn({
        name: loaded.name,
        description: loaded.description,
        provider: DOMAIN_PACK_SKILL_PROVIDER_NAME,
        resourceBase: {
          kind: 'directory',
          path: loaded.resourceDir,
        },
        path: loaded.skillPath,
        content: loaded.body,
      })

      renderedSkills.push({ name: loaded.name, text: rendered })
      mountedSummaries.push(toMountedSkillSummary(indexed))
      if (mountedSummaries.length >= DYNAMIC_SKILL_MAX_MOUNTED) break
    }

    return { renderedSkills, mountedSummaries }
  }

  function resolveEffectiveSignals(request) {
    if (Array.isArray(request.workspaceSignals)) {
      return request.workspaceSignals.map((s) => String(s).trim()).filter(Boolean)
    }
    const cwd = resolveWorkspaceCwd(ctx, {
      sessionId: request.sessionId,
      workspaceId: request.workspaceId,
    })
    return detectGitWorkspaceSignals(cwd)
  }

  async function finalizeOutcome({
    agentPreset,
    routeKind,
    phase,
    driver,
    reasonCode,
    mountedSkills,
    renderedSkills = [],
    deliverables = undefined,
    stopConditions = undefined,
    quickTaskId = undefined,
    quickTaskTitle = undefined,
    startedAt,
    sessionId = null,
    turnKey = null,
    prompt = '',
    stage = true,
    recordAudit = true,
  }) {
    const decisionDurationMs = routeKind === 'none' || routeKind === 'explicit_slash' || routeKind === 'local_skip'
      ? 0
      : Math.max(0, Date.now() - startedAt)
    const safeReason = sanitizeReasonCode(reasonCode, 'unknown')

    let quickTaskGuidance = null
    const cleanDeliverables = Array.isArray(deliverables) && deliverables.length > 0 ? [...deliverables] : undefined
    const cleanStops = Array.isArray(stopConditions) && stopConditions.length > 0 ? [...stopConditions] : undefined
    if (quickTaskId && (cleanDeliverables || cleanStops)) {
      const guidanceText = renderQuickTaskGuidance({
        quickTaskId,
        title: quickTaskTitle,
        deliverables: cleanDeliverables,
        stopConditions: cleanStops,
      })
      if (guidanceText) {
        quickTaskGuidance = { quickTaskId, text: guidanceText }
      }
    }

    const result = {
      ok: true,
      phase,
      routeKind,
      agentPreset,
      mountedSkills,
      ...(cleanDeliverables ? { deliverables: cleanDeliverables } : {}),
      ...(cleanStops ? { stopConditions: cleanStops } : {}),
      decisionDurationMs,
      reasonCode: safeReason,
      driver,
      ...(quickTaskId ? { quickTaskId } : {}),
    }

    let injectionToken
    if (stage && routeKind !== 'none') {
      injectionToken = stagingStore.stage({
        presetId: agentPreset,
        sessionId,
        turnKey,
        promptHash: hashPrompt(prompt),
        renderedSkills,
        quickTaskGuidance,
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
      quickTaskGuidance,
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
    const quickTaskId = typeof request.quickTaskId === 'string' && request.quickTaskId.trim() ? request.quickTaskId.trim() : null
    const strategy = typeof request.strategy === 'string' && request.strategy.trim() ? request.strategy.trim() : defaultStrategy
    const decisionModel = typeof request.decisionModel === 'string' && request.decisionModel.trim() ? request.decisionModel.trim() : undefined
    const customEndpoint = typeof request.customEndpoint === 'string' && request.customEndpoint.trim() ? request.customEndpoint.trim() : undefined
    const fallbackModelOverride = request.fallbackModelOverride
    const parentSignal = request.signal ?? null

    // --- Priority 2 scope gate: builtin general preset or non-dynamic pack -> 0ms skip ---
    // Checked before domain-skill lookup so builtin presets can NEVER mount domain skills
    // or trigger external requests (even if prompt has /domain-skill or quickTaskId).
    const domainRecord = isBuiltinGeneralPreset(rawPreset)
      ? null
      : getDomainModeEntryByPresetId(rawPreset)
    if (!domainRecord || domainRecord.domainMode?.skillMounting !== 'dynamic') {
      return finalizeOutcome({
        agentPreset: rawPreset,
        routeKind: 'none',
        phase: 'idle',
        driver: 'local',
        reasonCode: isBuiltinGeneralPreset(rawPreset) ? 'builtin_preset' : 'non_dynamic_preset',
        mountedSkills: [],
        startedAt,
        sessionId,
        turnKey,
        prompt,
        stage: false,
        recordAudit,
      })
    }

    const workspaceSignals = resolveEffectiveSignals(request)
    const getBindingsForPack = resolveBindingsGetter()
    const readySkills = getDomainSkillIndexForPreset(rawPreset, {
      workspaceSignals,
      getBindingsForPack,
      includeUnreadyDatasets: false,
    })
    const allPresetSkills = getDomainSkillIndexForPreset(rawPreset, {
      workspaceSignals,
      getBindingsForPack,
      includeUnreadyDatasets: true,
    })
    const readySkillMap = new Map(readySkills.map((s) => [s.name, s]))
    const allPresetSkillMap = new Map(allPresetSkills.map((s) => [s.name, s]))

    // --- Priority 1: Explicit `/<kebab-name>` -> 0ms skip decision engine ---
    const slashNames = extractExplicitSlashSkillNames(prompt)
    if (slashNames.length > 0) {
      const matchedReadyNames = slashNames.filter((name) => readySkillMap.has(name)).slice(0, DYNAMIC_SKILL_MAX_MOUNTED)
      if (matchedReadyNames.length > 0) {
        const { renderedSkills, mountedSummaries } = await loadZeroCopyRenderedSkills(
          matchedReadyNames,
          domainRecord,
          readySkillMap,
          parentSignal,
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

      const hasUnreadyMatch = slashNames.some((name) => {
        const entry = allPresetSkillMap.get(name)
        return Boolean(entry && entry.datasetReady === false)
      })
      return finalizeOutcome({
        agentPreset: rawPreset,
        routeKind: 'explicit_slash',
        phase: 'skipped',
        driver: 'local',
        reasonCode: hasUnreadyMatch ? 'explicit_slash_dataset_unready' : 'explicit_slash_passthrough',
        mountedSkills: [],
        startedAt,
        sessionId,
        turnKey,
        prompt,
        stage,
        recordAudit,
      })
    }

    // --- Priority 3: Greeting / ultra-short acknowledgment -> 0ms local skip ---
    if (!quickTaskId && isGreetingOrUltraShortAck(prompt)) {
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

    // --- Priority 4: Active Domain Quick Task (`quickTaskId`) narrow-pool routing ---
    if (quickTaskId) {
      const quickTasks = getQuickTasksForPreset(rawPreset)
      const matchedTask = quickTasks.find((qt) => qt.id === quickTaskId) ?? null
      if (matchedTask) {
        const deliverables = Array.isArray(matchedTask.deliverables) ? matchedTask.deliverables : []
        const stopConditions = Array.isArray(matchedTask.stopConditions) ? matchedTask.stopConditions : []
        const entryName = typeof matchedTask.entrySkill === 'string' && readySkillMap.has(matchedTask.entrySkill)
          ? matchedTask.entrySkill
          : null
        const maxAdditional = Math.max(0, DYNAMIC_SKILL_MAX_MOUNTED - (entryName ? 1 : 0))

        const readyConditionals = (Array.isArray(matchedTask.conditionalSkills) ? matchedTask.conditionalSkills : [])
          .filter((item) => (
            item
            && typeof item.skill === 'string'
            && item.skill !== entryName
            && readySkillMap.has(item.skill)
            && readySkillMap.get(item.skill)?.invocationPolicy !== 'user-only'
            && readySkillMap.get(item.skill)?.disableModelInvocation !== true
          ))
          .map((item) => {
            const skillMeta = readySkillMap.get(item.skill)
            return {
              skill: item.skill,
              when: item.when,
              groupLabel: skillMeta?.groupLabel ?? skillMeta?.group ?? null,
              description: skillMeta?.description ?? '',
            }
          })

        if (readyConditionals.length === 0 || maxAdditional === 0) {
          const baseNames = entryName ? [entryName] : []
          const { renderedSkills, mountedSummaries } = await loadZeroCopyRenderedSkills(
            baseNames,
            domainRecord,
            readySkillMap,
            parentSignal,
          )
          return finalizeOutcome({
            agentPreset: rawPreset,
            routeKind: 'quick_task_narrow',
            phase: mountedSummaries.length > 0 ? 'mounted' : 'none',
            driver: 'local',
            reasonCode: mountedSummaries.length > 0 ? 'quick_task_entry_only' : 'quick_task_no_ready_skills',
            mountedSkills: mountedSummaries,
            renderedSkills,
            deliverables,
            stopConditions,
            quickTaskId: matchedTask.id,
            quickTaskTitle: matchedTask.title,
            startedAt,
            sessionId,
            turnKey,
            prompt,
            stage,
            recordAudit,
          })
        }

        const qtBudget = createDecisionBudget(quickTaskTimeoutMs, parentSignal)
        let decisionRes
        let qtTimedOut = false
        try {
          decisionRes = await decisionClient.decide({
            strategy,
            ...(decisionModel ? { decisionModel } : {}),
            ...(customEndpoint ? { customEndpoint } : {}),
            ...(fallbackModelOverride ? { fallbackModelOverride } : {}),
            totalTimeoutMs: Math.max(1, qtBudget.remainingMs()),
            callTimeoutMs: Math.max(1, qtBudget.remainingMs()),
            maxInputBytes: DYNAMIC_SKILL_QUICK_TASK_MAX_INPUT_BYTES,
            maxOutputTokens,
            signal: qtBudget.signal,
            decisions: {
              buildRequest: ({ model, maxInputBytes }) => buildQuickTaskDecisionsRequest({
                model,
                prompt,
                quickTask: matchedTask,
                conditionalSkills: readyConditionals,
                maxInputBytes,
              }),
              validate: (payload) => parseQuickTaskConditionalResponse(payload, readyConditionals, maxAdditional),
            },
            systemone: {
              buildRequest: ({ model, maxInputBytes }) => buildQuickTaskSystemOneRequest({
                model,
                prompt,
                quickTask: matchedTask,
                conditionalSkills: readyConditionals,
                maxInputBytes,
              }),
              validate: (payload) => parseQuickTaskConditionalResponse(payload, readyConditionals, maxAdditional),
            },
            llm: {
              buildPrompt: ({ maxInputBytes }) => buildQuickTaskLlmPrompt({
                prompt,
                quickTask: matchedTask,
                conditionalSkills: readyConditionals,
                maxAdditional,
                maxInputBytes,
              }),
              validate: (parsedObj) => parseQuickTaskLlmResponse(parsedObj, readyConditionals, maxAdditional),
            },
          })
          qtTimedOut = qtBudget.isTimedOut()
        } finally {
          qtBudget.dispose()
        }

        if (decisionRes.ok) {
          const extraSkills = Array.isArray(decisionRes.value?.skills) ? decisionRes.value.skills : []
          const combinedNames = [...(entryName ? [entryName] : []), ...extraSkills].slice(0, DYNAMIC_SKILL_MAX_MOUNTED)
          const { renderedSkills, mountedSummaries } = await loadZeroCopyRenderedSkills(
            combinedNames,
            domainRecord,
            readySkillMap,
            parentSignal,
          )
          return finalizeOutcome({
            agentPreset: rawPreset,
            routeKind: 'quick_task_narrow',
            phase: mountedSummaries.length > 0 ? 'mounted' : 'none',
            driver: decisionRes.driver,
            reasonCode: 'ok',
            mountedSkills: mountedSummaries,
            renderedSkills,
            deliverables,
            stopConditions,
            quickTaskId: matchedTask.id,
            quickTaskTitle: matchedTask.title,
            startedAt,
            sessionId,
            turnKey,
            prompt,
            stage,
            recordAudit,
          })
        }

        // Strict fail-open on Quick Task: retain guaranteed `entrySkill` + deliverables/stopConditions!
        const retainedNames = entryName ? [entryName] : []
        const { renderedSkills, mountedSummaries } = await loadZeroCopyRenderedSkills(
          retainedNames,
          domainRecord,
          readySkillMap,
          parentSignal,
        )
        const baseReason = qtTimedOut ? 'timeout' : sanitizeReasonCode(decisionRes.reason_code, 'fail_open')
        const reasonCode = mountedSummaries.length > 0
          ? (baseReason === 'timeout' ? 'quick_task_timeout_entry_retained' : 'quick_task_fallback_entry_retained')
          : baseReason
        return finalizeOutcome({
          agentPreset: rawPreset,
          routeKind: 'quick_task_narrow',
          phase: mountedSummaries.length > 0 ? 'mounted' : 'fail_open',
          driver: 'fallback',
          reasonCode,
          mountedSkills: mountedSummaries,
          renderedSkills,
          deliverables,
          stopConditions,
          quickTaskId: matchedTask.id,
          quickTaskTitle: matchedTask.title,
          startedAt,
          sessionId,
          turnKey,
          prompt,
          stage,
          recordAudit,
        })
      }
    }

    // Also guard empty/greeting when an unknown quickTaskId fell through
    if (isGreetingOrUltraShortAck(prompt)) {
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

    // --- Priority 5: Free-form Domain Natural Language Prompt (Two-Stage Parallel Batching) ---
    const routableSkills = readySkills.filter(
      (skill) => skill.invocationPolicy !== 'user-only' && skill.disableModelInvocation !== true,
    )
    if (routableSkills.length === 0) {
      return finalizeOutcome({
        agentPreset: rawPreset,
        routeKind: 'two_stage',
        phase: 'none',
        driver: 'local',
        reasonCode: 'no_ready_dynamic_skills',
        mountedSkills: [],
        startedAt,
        sessionId,
        turnKey,
        prompt,
        stage,
        recordAudit,
      })
    }

    const totalBudget = createDecisionBudget(totalTimeoutMs, parentSignal)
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

      const stage1BatchRes = await decisionClient.decideBatch(stage1Requests, {
        totalTimeoutMs: stage1BudgetMs,
        callTimeoutMs: stage1BudgetMs,
        concurrency: Math.min(batches.length, maxConcurrent),
        signal: totalBudget.signal,
        warmDiscovery: true,
      })

      if (stage1BatchRes.succeededCount === 0) {
        const firstReason = stage1BatchRes.timedOut || totalBudget.isTimedOut()
          ? 'timeout'
          : (stage1BatchRes.results.find((r) => r && r.reason_code)?.reason_code ?? 'stage1_failed')
        return finalizeOutcome({
          agentPreset: rawPreset,
          routeKind: 'two_stage',
          phase: 'fail_open',
          driver: 'fallback',
          reasonCode: firstReason,
          mountedSkills: [],
          startedAt,
          sessionId,
          turnKey,
          prompt,
          stage,
          recordAudit,
        })
      }

      const stage1Driver = stage1BatchRes.results.find((r) => r.ok)?.driver ?? 'decisions'
      const candidateLists = stage1BatchRes.results.map((res) => (
        res.ok && Array.isArray(res.value?.candidates) ? res.value.candidates : []
      ))
      const topCandidates = aggregateStage1Candidates(candidateLists, stage1TopK)
      const topCandidateEntries = topCandidates
        .map((c) => readySkillMap.get(c.name))
        .filter(Boolean)

      if (topCandidateEntries.length === 0) {
        return finalizeOutcome({
          agentPreset: rawPreset,
          routeKind: 'two_stage',
          phase: 'none',
          driver: stage1Driver,
          reasonCode: 'stage1_no_match',
          mountedSkills: [],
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
          startedAt,
          sessionId,
          turnKey,
          prompt,
          stage,
          recordAudit,
        })
      }

      const { renderedSkills, mountedSummaries } = await loadZeroCopyRenderedSkills(
        selectedNames,
        domainRecord,
        readySkillMap,
        parentSignal,
      )
      if (mountedSummaries.length === 0) {
        return finalizeOutcome({
          agentPreset: rawPreset,
          routeKind: 'two_stage',
          phase: 'fail_open',
          driver: 'fallback',
          reasonCode: 'skill_content_unreadable',
          mountedSkills: [],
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
   * Build an `agent/pre-step` waterfall handler for a scoped Domain Mode preset.
   * Consumes one-shot staged turn injections when present (avoiding double-deciding)
   * or resolves dynamically on direct headless turns, injecting `<skill_content>`
   * messages strictly with `source: { kind: 'skill-invocation', ... }` without
   * mutating original user messages or calling `ctx.skills.invalidate()`.
   */
  function createPreStepHandler({ presetId }) {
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

      let renderedSkills = []
      let quickTaskGuidance = null

      try {
        const staged = stagingStore.consume({
          presetId,
          sessionId,
          turnKey,
          promptText,
        })
        if (staged) {
          renderedSkills = Array.isArray(staged.renderedSkills) ? staged.renderedSkills : []
          quickTaskGuidance = staged.quickTaskGuidance ?? null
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
              agentPreset: presetId,
              prompt: promptText,
              sessionId,
              turnKey,
              workspaceSignals,
              signal,
            },
            { stage: false, recordAudit: true },
          )
          renderedSkills = outcome.renderedSkills
          quickTaskGuidance = outcome.quickTaskGuidance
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

      if (quickTaskGuidance && typeof quickTaskGuidance.text === 'string' && quickTaskGuidance.text) {
        const guidanceName = `quick-task:${quickTaskGuidance.quickTaskId}`
        if (!alreadyInjectedNames.has(guidanceName)) {
          injections.push(createUserMessageFn({
            content: [{ type: 'text', text: quickTaskGuidance.text }],
            source: {
              kind: 'skill-invocation',
              name: guidanceName,
              form: 'instructions',
            },
          }))
        }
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

function resolveRouteTail(pathname, prefix) {
  if (pathname === DYNAMIC_SKILL_MOUNT_PATH || pathname === `${prefix}${DYNAMIC_SKILL_MOUNT_PATH}`) {
    return 'mount'
  }
  if (pathname === DYNAMIC_SKILL_AUDIT_PATH || pathname === `${prefix}${DYNAMIC_SKILL_AUDIT_PATH}`) {
    return 'audit'
  }
  return null
}

async function readFetchJsonBody(request, maxBytes) {
  const contentLength = request.headers.get('content-length')
  if (contentLength && /^\d+$/.test(contentLength) && Number(contentLength) > maxBytes) {
    fail(413, 'request body too large')
  }
  const raw = await request.text()
  if (Buffer.byteLength(raw, 'utf8') > maxBytes) {
    fail(413, 'request body too large')
  }
  if (!raw.trim()) return {}
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    fail(400, 'invalid JSON body')
  }
  if (!isPlainObject(parsed)) {
    fail(400, 'request body must be a JSON object')
  }
  return parsed
}

function validateMountPayload(body) {
  if (!isPlainObject(body)) fail(400, 'request body must be a JSON object')
  if (body.prompt !== undefined && typeof body.prompt !== 'string') {
    fail(400, 'prompt must be a string')
  }
  if (body.agentPreset !== undefined && typeof body.agentPreset !== 'string') {
    fail(400, 'agentPreset must be a string')
  }
  if (body.quickTaskId !== undefined && body.quickTaskId !== null && typeof body.quickTaskId !== 'string') {
    fail(400, 'quickTaskId must be a string')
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
  return {
    agentPreset: typeof body.agentPreset === 'string' ? body.agentPreset.trim() : 'standard',
    prompt: typeof body.prompt === 'string' ? body.prompt : '',
    ...(typeof body.quickTaskId === 'string' && body.quickTaskId.trim() ? { quickTaskId: body.quickTaskId.trim() } : {}),
    ...(typeof body.sessionId === 'string' && body.sessionId.trim() ? { sessionId: body.sessionId.trim() } : {}),
    ...(typeof body.turnKey === 'string' && body.turnKey.trim() ? { turnKey: body.turnKey.trim() } : {}),
    ...(typeof body.workspaceId === 'string' && body.workspaceId.trim() ? { workspaceId: body.workspaceId.trim() } : {}),
    ...(Array.isArray(body.workspaceSignals) ? { workspaceSignals: body.workspaceSignals } : {}),
    ...(typeof body.strategy === 'string' ? { strategy: body.strategy } : {}),
    ...(typeof body.decisionModel === 'string' ? { decisionModel: body.decisionModel } : {}),
    ...(typeof body.customEndpoint === 'string' ? { customEndpoint: body.customEndpoint } : {}),
    ...(body.fallbackModelOverride !== undefined ? { fallbackModelOverride: body.fallbackModelOverride } : {}),
  }
}

async function dispatchRoute(service, tail, method, searchParams, readBody, signal) {
  if (tail === 'mount') {
    if (method !== 'POST') fail(405, 'method not allowed', { allow: 'POST' })
    const rawBody = await readBody()
    const payload = validateMountPayload(rawBody)
    return service.mountForTurn({ ...payload, signal })
  }
  if (tail === 'audit') {
    if (method !== 'GET') fail(405, 'method not allowed', { allow: 'GET' })
    const rawLimit = searchParams.get('limit')
    const limit = rawLimit !== null ? Number(rawLimit) : 50
    const entries = await service.readAuditEntries(limit)
    return { ok: true, entries }
  }
  fail(404, 'not found')
}

export function createDynamicSkillMountingHandler(ctx, config = {}, existingService = null) {
  const prefix = normalizeMountPrefix(config.mountPrefix)
  const trusted = trustedHostSet(config.trustedHosts)
  const service = existingService ?? createDynamicSkillMountingService(ctx, config)

  return async function handleDynamicSkillMounting(req, res) {
    try {
      fence(req, trusted, { requireOriginForNonGet: true })
      let url
      try {
        url = new URL(req.url ?? '', 'http://localhost')
      } catch {
        fail(400, 'invalid request URL')
      }
      const tail = resolveRouteTail(url.pathname, prefix)
      if (!tail) fail(404, 'not found')
      const result = await dispatchRoute(
        service,
        tail,
        req.method,
        url.searchParams,
        () => readHostJsonBody(req, {
          maxBytes: MAX_REQUEST_BODY_BYTES,
          messages: {
            tooLarge: 'request body too large',
            invalidJson: 'invalid JSON body',
            objectRequired: 'request body must be a JSON object',
          },
        }),
        req.signal,
      )
      return send(res, 200, result)
    } catch (error) {
      if (error instanceof HostRouteError) {
        return send(res, error.status, { error: error.message }, error.headers)
      }
      return send(res, 200, {
        ok: true,
        phase: 'fail_open',
        routeKind: 'two_stage',
        agentPreset: 'standard',
        mountedSkills: [],
        decisionDurationMs: 0,
        reasonCode: 'internal_error',
        driver: 'fallback',
      })
    }
  }
}

function fetchJsonResponse(value, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...extraHeaders,
    },
  })
}

export function createDynamicSkillMountingFetchHandler(ctx, config = {}, existingService = null) {
  const prefix = normalizeMountPrefix(config.mountPrefix)
  const service = existingService ?? createDynamicSkillMountingService(ctx, config)

  return async function handleDynamicSkillMountingFetch(request) {
    try {
      const secFetchSite = request.headers.get('sec-fetch-site')
      if (typeof secFetchSite === 'string' && secFetchSite.toLowerCase() === 'cross-site') {
        fail(403, 'cross-site request rejected')
      }
      let url
      try {
        url = new URL(request.url)
      } catch {
        fail(400, 'invalid request URL')
      }
      const tail = resolveRouteTail(url.pathname, prefix)
      if (!tail) fail(404, 'not found')
      const result = await dispatchRoute(
        service,
        tail,
        request.method,
        url.searchParams,
        () => readFetchJsonBody(request, MAX_REQUEST_BODY_BYTES),
        request.signal,
      )
      return fetchJsonResponse(result, 200)
    } catch (error) {
      if (error instanceof HostRouteError) {
        return fetchJsonResponse({ error: error.message }, error.status, error.headers)
      }
      return fetchJsonResponse({
        ok: true,
        phase: 'fail_open',
        routeKind: 'two_stage',
        agentPreset: 'standard',
        mountedSkills: [],
        decisionDurationMs: 0,
        reasonCode: 'internal_error',
        driver: 'fallback',
      }, 200)
    }
  }
}

/**
 * Register the host Dynamic Skill Mounting service & HTTP endpoints on `dsh`:
 *   - `POST /thoughtdag/api/domain-skills/mount` (and `/api/domain-skills/mount`)
 *   - `GET  /thoughtdag/api/domain-skills/audit` (and `/api/domain-skills/audit`)
 * Publishes the service via the shared host symbol so scoped `domain-mode-scope-plugin`
 * `agent/pre-step` hooks share the exact staging store, decision client, and audit log.
 */
export function registerDynamicSkillMounting(ctx, config = {}) {
  const service = createDynamicSkillMountingService(ctx, config)
  setSharedDynamicSkillMountingService(service)

  const prefix = normalizeMountPrefix(config.mountPrefix)
  const disposers = [
    () => {
      if (getSharedDynamicSkillMountingService() === service) {
        setSharedDynamicSkillMountingService(null)
      }
    },
  ]
  let connectionMounted = false

  const mountConnectionRoutes = (scope, connection) => {
    if (connectionMounted || !connection?.fetch || typeof connection.fetch.register !== 'function') {
      return
    }
    connectionMounted = true
    const fetchHandler = createDynamicSkillMountingFetchHandler(ctx, config, service)
    const routeSpecs = [
      { path: DYNAMIC_SKILL_MOUNT_PATH, methods: ['POST'], label: 'domain skills: dynamic mount' },
      { path: DYNAMIC_SKILL_AUDIT_PATH, methods: ['GET'], label: 'domain skills: redacted audit' },
    ]
    const registerOne = (spec) => connection.fetch.register({
      path: spec.path,
      methods: spec.methods,
      requestBody: spec.methods.includes('POST') ? 'buffered' : undefined,
      fetch: fetchHandler,
    })
    for (const spec of routeSpecs) {
      const dispose = typeof scope?.effect === 'function'
        ? scope.effect(() => registerOne(spec), spec.label)
        : registerOne(spec)
      if (typeof dispose === 'function') disposers.push(dispose)
    }
  }

  if (typeof ctx?.inject === 'function') {
    ctx.inject(['connection'], (scope) => {
      mountConnectionRoutes(scope, safeService(scope, 'connection'))
    })
  }
  if (!connectionMounted) {
    const directConn = safeService(ctx, 'connection')
    if (directConn) mountConnectionRoutes(ctx, directConn)
  }

  const webServer = safeService(ctx, 'webServer')
  if (webServer && typeof webServer.register === 'function') {
    const nodeHandler = createDynamicSkillMountingHandler(ctx, config, service)
    const mountMount = () => webServer.register({
      kind: 'exact',
      path: `${prefix}${DYNAMIC_SKILL_MOUNT_PATH}`,
      handler: nodeHandler,
    })
    const mountAudit = () => webServer.register({
      kind: 'exact',
      path: `${prefix}${DYNAMIC_SKILL_AUDIT_PATH}`,
      handler: nodeHandler,
    })
    const d1 = typeof ctx?.effect === 'function'
      ? ctx.effect(mountMount, 'workbench dynamic skill mounting')
      : mountMount()
    const d2 = typeof ctx?.effect === 'function'
      ? ctx.effect(mountAudit, 'workbench dynamic skill audit')
      : mountAudit()
    if (typeof d1 === 'function') disposers.push(d1)
    if (typeof d2 === 'function') disposers.push(d2)
  }

  return () => {
    for (const dispose of disposers.reverse()) {
      if (typeof dispose === 'function') dispose()
    }
  }
}
