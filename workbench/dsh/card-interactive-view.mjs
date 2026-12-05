/**
 * Host dual-driver decision service & HTTP routes for ADR-0015 Card Interactive View
 * (`卡面交互视图`, Ticket #135, Part of #133; shared dual-driver client extracted in #160).
 *
 * Mounts three authenticated / origin-fenced endpoints:
 *   - GET  /api/workbench/card-view/models
 *   - POST /api/workbench/card-view/decide
 *   - GET  /api/workbench/card-view/audit
 *
 * Strict invariants:
 *   - Deterministic AST slicing first (`sliceMarkdownForCardView`): short plain text or
 *     zero-candidate prose returns `kept_compact` with zero model calls.
 *   - Delegates dual-driver routing, Magpie discovery, write-only `ctx.credentials` resolution,
 *     concurrency semaphore (`maxConcurrent = 2`, fail-fast `'reject'`), timeout budgets, and
 *     lightweight `ctx.llm` fallback to `./dual-driver-decision.mjs`.
 *   - Fail-closed on any transport error, timeout, malformed payload, tool call, truncation,
 *     or prompt injection -> returns `status: 'fallback', mode: 'compact_text'`.
 *   - Strictly decoupled from `ctx.sessionTitle`; never touches or mutates `dsh` sessions.
 *   - Redacted atomic local audit ledger (`0o600`, max 200 events): never persists raw
 *     questions, answers, block text, custom URLs, or API keys.
 */
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, open, readFile, rename, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import {
  CARD_VIEW_DEFAULT_MAX_INPUT_BYTES,
  CARD_VIEW_DEFAULT_UPGRADE_THRESHOLD,
  CARD_VIEW_MAX_BLOCKS,
  buildDecisionsApiRequest,
  buildFallbackLlmDecisionPrompt,
  buildSystemOneRequest,
  isValidCardViewDecisionStrategy,
  isValidCardViewDriver,
  isValidCardWidgetKind,
  parseDecisionsApiResponse,
  parseFallbackLlmDecisionText,
  parseSystemOneResponse,
  sliceMarkdownForCardView,
} from '../../packages/workbench-protocols/src/card-interactive-view-contract.mjs'
import {
  DEFAULT_DISCOVERY_CACHE_TTL_MS as SHARED_DEFAULT_DISCOVERY_CACHE_TTL_MS,
  DEFAULT_DISCOVERY_TIMEOUT_MS as SHARED_DEFAULT_DISCOVERY_TIMEOUT_MS,
  DEFAULT_MAX_OUTPUT_TOKENS as SHARED_DEFAULT_MAX_OUTPUT_TOKENS,
  DEFAULT_MAX_RESPONSE_BYTES as SHARED_DEFAULT_MAX_RESPONSE_BYTES,
  DEFAULT_TIMEOUT_MS as SHARED_DEFAULT_TIMEOUT_MS,
  MAGPIE_DECIDERS_HEADER,
  createDualDriverDecisionClient,
  filterMagpieDecisionModels,
  normalizeMagpieDecisionsUrl,
  normalizeMagpieModelsUrl,
  normalizeSystemOneUrl,
  parseModelOverride,
  sanitizeModelId,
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

export {
  MAGPIE_DECIDERS_HEADER,
  filterMagpieDecisionModels,
  normalizeMagpieDecisionsUrl,
  normalizeMagpieModelsUrl,
  normalizeSystemOneUrl,
}

export const CARD_VIEW_BASE_PATH = '/api/workbench/card-view'
export const CARD_VIEW_MODELS_PATH = '/api/workbench/card-view/models'
export const CARD_VIEW_DECIDE_PATH = '/api/workbench/card-view/decide'
export const CARD_VIEW_AUDIT_PATH = '/api/workbench/card-view/audit'

export const DEFAULT_MAX_INPUT_BYTES = CARD_VIEW_DEFAULT_MAX_INPUT_BYTES
export const DEFAULT_MAX_OUTPUT_TOKENS = SHARED_DEFAULT_MAX_OUTPUT_TOKENS
export const DEFAULT_TIMEOUT_MS = SHARED_DEFAULT_TIMEOUT_MS
export const DEFAULT_DISCOVERY_TIMEOUT_MS = SHARED_DEFAULT_DISCOVERY_TIMEOUT_MS
export const DEFAULT_DISCOVERY_CACHE_TTL_MS = SHARED_DEFAULT_DISCOVERY_CACHE_TTL_MS
export const DEFAULT_MAX_RESPONSE_BYTES = SHARED_DEFAULT_MAX_RESPONSE_BYTES
export const DEFAULT_MAX_CONCURRENT = 2
export const DEFAULT_MAX_AUDIT_EVENTS = 200

const MAX_REQUEST_BODY_BYTES = 512 * 1024
const AUDIT_SCHEMA_VERSION = 1

// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F-\u009F\u00AD\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/

const ledgerLocks = new Map()

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function assertSafeTree(root) {
  const stack = [root]
  while (stack.length > 0) {
    const cur = stack.pop()
    if (typeof cur === 'number' && !Number.isFinite(cur)) return false
    if (cur && typeof cur === 'object') {
      for (const [key, val] of Object.entries(cur)) {
        if (key === '__proto__' || key === 'prototype' || key === 'constructor') return false
        stack.push(val)
      }
    }
  }
  return true
}

function toPositiveInt(value, fallback, max = Number.MAX_SAFE_INTEGER) {
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed <= 0) return fallback
  return Math.min(parsed, max)
}

function toNonNegativeInt(value) {
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed < 0) return 0
  return Math.floor(parsed)
}

// --- Redacted atomic local audit ledger ---

function sanitizeAuditWidgets(widgets) {
  if (!Array.isArray(widgets)) return []
  const out = []
  for (const w of widgets) {
    if (isValidCardWidgetKind(w)) out.push(w)
    if (out.length >= CARD_VIEW_MAX_BLOCKS) break
  }
  return out
}

function createEmptyAuditLedger() {
  return {
    schemaVersion: AUDIT_SCHEMA_VERSION,
    totals: {
      totalCalls: 0,
      upgradedCount: 0,
      keptCompactCount: 0,
      fallbackCount: 0,
      errorCount: 0,
      driverCounts: {
        decisions: 0,
        systemone: 0,
        llm: 0,
        fallback: 0,
      },
      totalDurationMs: 0,
      totalInputTokens: 0,
      totalOutputTokens: 0,
    },
    recentEvents: [],
  }
}

function sanitizeAuditEvent(raw) {
  const validStatuses = new Set(['upgraded', 'kept_compact', 'fallback', 'error'])
  const status = validStatuses.has(raw.status) ? raw.status : 'error'
  const driver = isValidCardViewDriver(raw.driver) ? raw.driver : 'fallback'
  return {
    timestamp: typeof raw.timestamp === 'string' && raw.timestamp ? raw.timestamp : new Date().toISOString(),
    status,
    driver,
    model: sanitizeModelId(raw.model),
    durationMs: toNonNegativeInt(raw.durationMs),
    inputTokens: toNonNegativeInt(raw.inputTokens),
    outputTokens: toNonNegativeInt(raw.outputTokens),
    selectedWidgets: sanitizeAuditWidgets(raw.selectedWidgets),
    reason: sanitizeReasonCode(raw.reason, 'unknown'),
  }
}

function normalizeAuditLedger(raw, maxEvents) {
  const base = createEmptyAuditLedger()
  if (!isPlainObject(raw)) return base
  const totals = isPlainObject(raw.totals) ? raw.totals : {}
  const rawDrivers = isPlainObject(totals.driverCounts) ? totals.driverCounts : {}
  const events = Array.isArray(raw.recentEvents)
    ? raw.recentEvents.filter(isPlainObject).map(sanitizeAuditEvent).slice(-maxEvents)
    : []
  const fallbackTotalDuration = events.reduce((acc, ev) => acc + ev.durationMs, 0)
  base.totals = {
    totalCalls: toNonNegativeInt(totals.totalCalls),
    upgradedCount: toNonNegativeInt(totals.upgradedCount),
    keptCompactCount: toNonNegativeInt(totals.keptCompactCount),
    fallbackCount: toNonNegativeInt(totals.fallbackCount),
    errorCount: toNonNegativeInt(totals.errorCount),
    driverCounts: {
      decisions: toNonNegativeInt(rawDrivers.decisions),
      systemone: toNonNegativeInt(rawDrivers.systemone),
      llm: toNonNegativeInt(rawDrivers.llm),
      fallback: toNonNegativeInt(rawDrivers.fallback),
    },
    totalDurationMs: totals.totalDurationMs !== undefined
      ? toNonNegativeInt(totals.totalDurationMs)
      : fallbackTotalDuration,
    totalInputTokens: toNonNegativeInt(totals.totalInputTokens),
    totalOutputTokens: toNonNegativeInt(totals.totalOutputTokens),
  }
  base.recentEvents = events
  return base
}

async function withLedgerLock(key, action) {
  const prev = ledgerLocks.get(key) ?? Promise.resolve()
  let release
  const done = new Promise(resolveDone => { release = resolveDone })
  const tail = prev.then(() => done)
  ledgerLocks.set(key, tail)
  await prev
  try {
    return await action()
  } finally {
    release()
    if (ledgerLocks.get(key) === tail) ledgerLocks.delete(key)
  }
}

async function assertNoSymlinkFile(filePath) {
  const resolved = resolve(filePath)
  const parent = dirname(resolved)
  const parentStat = await lstat(parent).catch(err => (err?.code === 'ENOENT' ? null : Promise.reject(err)))
  if (parentStat) {
    if (parentStat.isSymbolicLink() || !parentStat.isDirectory()) {
      throw new Error('unsafe audit directory')
    }
  }
  const fileStat = await lstat(resolved).catch(err => (err?.code === 'ENOENT' ? null : Promise.reject(err)))
  if (fileStat) {
    if (fileStat.isSymbolicLink() || !fileStat.isFile()) {
      throw new Error('unsafe audit file')
    }
  }
  return resolved
}

function createAuditLedgerStore({ filePath, maxEvents = DEFAULT_MAX_AUDIT_EVENTS }) {
  const resolvedPath = resolve(filePath)
  let memoryCache = null

  async function loadUnsafe() {
    if (memoryCache) return memoryCache
    try {
      await assertNoSymlinkFile(resolvedPath)
      const raw = await readFile(resolvedPath, 'utf8')
      memoryCache = normalizeAuditLedger(JSON.parse(raw), maxEvents)
      return memoryCache
    } catch {
      memoryCache = createEmptyAuditLedger()
      return memoryCache
    }
  }

  async function persistUnsafe(ledger) {
    const target = await assertNoSymlinkFile(resolvedPath)
    const parent = dirname(target)
    await mkdir(parent, { recursive: true, mode: 0o700 })
    const temporary = join(parent, `.${randomUUID()}.tmp`)
    let handle
    try {
      handle = await open(temporary, 'wx', 0o600)
      await handle.writeFile(Buffer.from(JSON.stringify(ledger, null, 2) + '\n', 'utf8'))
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
    async record(rawEvent) {
      const event = sanitizeAuditEvent(rawEvent)
      return withLedgerLock(resolvedPath, async () => {
        const ledger = await loadUnsafe()
        ledger.totals.totalCalls += 1
        if (event.status === 'upgraded') ledger.totals.upgradedCount += 1
        else if (event.status === 'kept_compact') ledger.totals.keptCompactCount += 1
        else if (event.status === 'fallback') ledger.totals.fallbackCount += 1
        else ledger.totals.errorCount += 1
        ledger.totals.driverCounts[event.driver] = (ledger.totals.driverCounts[event.driver] ?? 0) + 1
        ledger.totals.totalDurationMs += event.durationMs
        ledger.totals.totalInputTokens += event.inputTokens
        ledger.totals.totalOutputTokens += event.outputTokens
        ledger.recentEvents.push(event)
        if (ledger.recentEvents.length > maxEvents) {
          ledger.recentEvents = ledger.recentEvents.slice(-maxEvents)
        }
        try {
          await persistUnsafe(ledger)
        } catch {
          // Retain in-memory ledger; disk failure must never crash card-view routes.
        }
        return event
      })
    },
    async summary(limit = 50) {
      const boundedLimit = toPositiveInt(limit, 50, maxEvents)
      return withLedgerLock(resolvedPath, async () => {
        const ledger = await loadUnsafe()
        const avgDurationMs = ledger.totals.totalCalls > 0
          ? Math.round(ledger.totals.totalDurationMs / ledger.totals.totalCalls)
          : 0
        return {
          ok: true,
          totalCalls: ledger.totals.totalCalls,
          upgradedCount: ledger.totals.upgradedCount,
          keptCompactCount: ledger.totals.keptCompactCount,
          fallbackCount: ledger.totals.fallbackCount,
          errorCount: ledger.totals.errorCount,
          driverCounts: { ...ledger.totals.driverCounts },
          avgDurationMs,
          totalInputTokens: ledger.totals.totalInputTokens,
          totalOutputTokens: ledger.totals.totalOutputTokens,
          recentEvents: ledger.recentEvents.slice(-boundedLimit).map(ev => ({
            ...ev,
            selectedWidgets: [...ev.selectedWidgets],
          })),
        }
      })
    },
  }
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
  return join(baseDir, 'card-view', 'audit.json')
}

// --- Core service factory ---

export function createCardInteractiveViewService(ctx, config = {}) {
  const maxInputBytes = toPositiveInt(config.maxInputBytes, DEFAULT_MAX_INPUT_BYTES, 128 * 1024)
  const maxOutputTokens = toPositiveInt(config.maxOutputTokens, DEFAULT_MAX_OUTPUT_TOKENS, 1024)
  const timeoutMs = toPositiveInt(config.timeoutMs, DEFAULT_TIMEOUT_MS, 120_000)
  const discoveryTimeoutMs = toPositiveInt(config.discoveryTimeoutMs, DEFAULT_DISCOVERY_TIMEOUT_MS, 60_000)
  const discoveryCacheTtlMs = toPositiveInt(config.discoveryCacheTtlMs, DEFAULT_DISCOVERY_CACHE_TTL_MS, 300_000)
  const maxResponseBytes = toPositiveInt(config.maxResponseBytes, DEFAULT_MAX_RESPONSE_BYTES, 16 * 1024 * 1024)
  const maxConcurrent = toPositiveInt(config.maxConcurrent, DEFAULT_MAX_CONCURRENT, 16)
  const maxAuditEvents = toPositiveInt(config.maxAuditEvents, DEFAULT_MAX_AUDIT_EVENTS, 2000)
  const upgradeThreshold = (
    typeof config.upgradeThreshold === 'number'
    && Number.isFinite(config.upgradeThreshold)
    && config.upgradeThreshold >= 0
    && config.upgradeThreshold <= 1
  )
    ? config.upgradeThreshold
    : CARD_VIEW_DEFAULT_UPGRADE_THRESHOLD

  const decisionClient = createDualDriverDecisionClient(ctx, {
    maxInputBytes,
    maxOutputTokens,
    timeoutMs,
    discoveryTimeoutMs,
    discoveryCacheTtlMs,
    maxResponseBytes,
    maxConcurrent,
    concurrencyPolicy: 'reject',
    fetch: config.fetch,
    resolveMagpieProfile: config.resolveMagpieProfile,
    provider: config.provider,
    model: config.model,
  })

  const ledger = createAuditLedgerStore({
    filePath: defaultAuditFilePath(config),
    maxEvents: maxAuditEvents,
  })

  async function getModels({ refresh = false } = {}, signal) {
    return decisionClient.getModels({ refresh, signal })
  }

  function makeFailClosedResponse(sliced, reason, durationMs) {
    return {
      ok: true,
      status: 'fallback',
      mode: 'compact_text',
      driver: 'fallback',
      model: null,
      reason: sanitizeReasonCode(reason, 'unknown'),
      responseFingerprint: sliced.responseFingerprint,
      selectedBlocks: [],
      durationMs,
    }
  }

  async function recordAndBuildDecisionOutcome({
    decision,
    driver,
    model,
    sliced,
    upgradeProbability,
    usage,
    startedAt,
  }) {
    const durationMs = Date.now() - startedAt
    const normalizedUsage = {
      inputTokens: toNonNegativeInt(usage?.inputTokens),
      outputTokens: toNonNegativeInt(usage?.outputTokens),
    }

    if (decision.shouldUpgrade) {
      const selectedWidgets = decision.blocks.map(b => b.widgetKind)
      await ledger.record({
        status: 'upgraded',
        driver,
        model,
        durationMs,
        inputTokens: normalizedUsage.inputTokens,
        outputTokens: normalizedUsage.outputTokens,
        selectedWidgets,
        reason: 'ok',
      })
      return {
        ok: true,
        status: 'upgraded',
        mode: 'interactive',
        driver,
        model,
        reason: 'ok',
        responseFingerprint: sliced.responseFingerprint,
        selectedBlocks: decision.blocks,
        ...(typeof upgradeProbability === 'number' ? { upgradeProbability } : {}),
        usage: normalizedUsage,
        durationMs,
      }
    }

    await ledger.record({
      status: 'kept_compact',
      driver,
      model,
      durationMs,
      inputTokens: normalizedUsage.inputTokens,
      outputTokens: normalizedUsage.outputTokens,
      selectedWidgets: [],
      reason: 'model_kept_compact',
    })
    return {
      ok: true,
      status: 'kept_compact',
      mode: 'compact_text',
      driver,
      model,
      reason: 'model_kept_compact',
      responseFingerprint: sliced.responseFingerprint,
      selectedBlocks: [],
      ...(typeof upgradeProbability === 'number' ? { upgradeProbability } : {}),
      usage: normalizedUsage,
      durationMs,
    }
  }

  async function decide(body, signal) {
    const startedAt = Date.now()

    // Validate control parameters up front before fast-path or upstream calls.
    let strategy = 'auto'
    if (body.strategy !== undefined && body.strategy !== null && body.strategy !== '') {
      if (!isValidCardViewDecisionStrategy(body.strategy)) {
        fail(400, 'strategy must be auto, magpie_only, or custom_systemone')
      }
      strategy = body.strategy
    }

    const overrideCheck = parseModelOverride(body.fallbackModelOverride)
    if (!overrideCheck.ok) {
      fail(400, overrideCheck.error)
    }

    let explicitDecisionModel = null
    if (body.decisionModel !== undefined && body.decisionModel !== null) {
      if (typeof body.decisionModel !== 'string') {
        fail(400, 'decisionModel must be a string')
      }
      const trimmedModel = body.decisionModel.trim()
      if (trimmedModel.length > 160 || CONTROL_CHAR_RE.test(trimmedModel)) {
        fail(400, 'decisionModel contains invalid characters or exceeds length limit')
      }
      explicitDecisionModel = trimmedModel || null
    }

    let systemOneUrl = null
    if (strategy === 'custom_systemone') {
      systemOneUrl = normalizeSystemOneUrl(body.customEndpoint)
      if (!systemOneUrl) {
        fail(400, 'customEndpoint must be a valid http(s) URL without embedded credentials')
      }
    } else if (body.customEndpoint !== undefined && body.customEndpoint !== null && body.customEndpoint !== '') {
      if (!normalizeSystemOneUrl(body.customEndpoint)) {
        fail(400, 'customEndpoint must be a valid http(s) URL without embedded credentials')
      }
    }

    const question = typeof body.question === 'string' ? body.question : ''
    const responseText = typeof body.response === 'string' ? body.response : ''

    // Step 1: Deterministic AST fast-path (zero model calls).
    const sliced = sliceMarkdownForCardView(responseText)
    if (sliced.budget !== 'compact_candidate' || sliced.blocks.length === 0) {
      const durationMs = Date.now() - startedAt
      await ledger.record({
        status: 'kept_compact',
        driver: 'fallback',
        model: null,
        durationMs,
        inputTokens: 0,
        outputTokens: 0,
        selectedWidgets: [],
        reason: 'no_structured_blocks',
      })
      return {
        ok: true,
        status: 'kept_compact',
        mode: 'compact_text',
        driver: 'fallback',
        model: null,
        reason: 'no_structured_blocks',
        responseFingerprint: sliced.responseFingerprint,
        selectedBlocks: [],
        durationMs,
      }
    }

    // Step 2: Shared dual-driver decision routing (semaphore + timeouts + fallback).
    const outcome = await decisionClient.decide({
      strategy,
      decisionModel: explicitDecisionModel,
      customEndpoint: systemOneUrl,
      fallbackModelOverride: overrideCheck.route,
      signal,
      decisions: {
        buildRequest: ({ model, maxInputBytes: bytes }) => buildDecisionsApiRequest({
          model,
          question,
          sliced,
          maxInputBytes: bytes,
        }),
        validate: (json) => {
          const parsed = parseDecisionsApiResponse(json, sliced, { upgradeThreshold })
          if (!parsed.ok) {
            return { ok: false, reason_code: parsed.reason || 'invalid_payload', usage: parsed.usage }
          }
          return {
            ok: true,
            value: parsed.decision,
            meta: { upgradeProbability: parsed.upgradeProbability },
            usage: parsed.usage,
          }
        },
      },
      systemone: {
        buildRequest: ({ model, maxInputBytes: bytes }) => buildSystemOneRequest({
          model,
          question,
          sliced,
          maxInputBytes: bytes,
        }),
        validate: (json) => {
          const parsed = parseSystemOneResponse(json, sliced, { upgradeThreshold })
          if (!parsed.ok) {
            return { ok: false, reason_code: parsed.reason || 'invalid_payload', usage: parsed.usage }
          }
          return {
            ok: true,
            value: parsed.decision,
            meta: { upgradeProbability: parsed.upgradeProbability },
            usage: parsed.usage,
          }
        },
      },
      llm: {
        buildPrompt: ({ maxInputBytes: bytes }) => buildFallbackLlmDecisionPrompt({
          question,
          sliced,
          maxInputBytes: bytes,
        }),
        parseText: (rawText) => {
          const parsed = parseFallbackLlmDecisionText(rawText, sliced)
          if (!parsed.ok) {
            return { ok: false, reason_code: parsed.reason || 'invalid_json' }
          }
          return { ok: true, value: parsed.decision }
        },
      },
    })

    if (outcome.ok) {
      return await recordAndBuildDecisionOutcome({
        decision: outcome.value,
        driver: outcome.driver,
        model: outcome.model,
        sliced,
        upgradeProbability: outcome.meta?.upgradeProbability,
        usage: outcome.usage,
        startedAt,
      })
    }

    const durationMs = Date.now() - startedAt
    await ledger.record({
      status: outcome.auditStatus,
      driver: 'fallback',
      model: outcome.model,
      durationMs,
      inputTokens: outcome.usage.inputTokens,
      outputTokens: outcome.usage.outputTokens,
      selectedWidgets: [],
      reason: outcome.reason_code,
    })
    return makeFailClosedResponse(sliced, outcome.reason_code, durationMs)
  }

  async function getAudit(limit) {
    return ledger.summary(limit)
  }

  return {
    getModels,
    decide,
    getAudit,
    clearDiscoveryCache: () => decisionClient.clearDiscoveryCache(),
    getActiveCallCount: () => decisionClient.getActiveCallCount(),
    auditFilePath: ledger.filePath,
    limits: Object.freeze({
      maxInputBytes,
      maxOutputTokens,
      timeoutMs,
      discoveryTimeoutMs,
      discoveryCacheTtlMs,
      maxResponseBytes,
      maxConcurrent,
      maxAuditEvents,
    }),
  }
}

// --- HTTP transport adapters (Node webServer + dsh connection.fetch) ---

async function readNodeJsonBody(req, maxBytes = MAX_REQUEST_BODY_BYTES) {
  const parsed = await readHostJsonBody(req, {
    maxBytes,
    allowEmpty: true,
    messages: {
      tooLarge: 'request body too large',
      invalidJson: 'invalid JSON',
      objectRequired: 'JSON object required',
    },
  })
  if (!isPlainObject(parsed) || !assertSafeTree(parsed)) {
    fail(400, 'JSON object required')
  }
  return parsed
}

async function readFetchJsonBody(request, maxBytes = MAX_REQUEST_BODY_BYTES) {
  const contentLength = request.headers.get('content-length')
  if (contentLength && /^\d+$/.test(contentLength) && Number(contentLength) > maxBytes) {
    fail(413, 'request body too large')
  }
  if (!request.body) return {}
  const reader = request.body.getReader()
  const chunks = []
  let size = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxBytes) {
        await reader.cancel().catch(() => {})
        fail(413, 'request body too large')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  if (size === 0) return {}
  let parsed
  try {
    parsed = JSON.parse(Buffer.concat(chunks, size).toString('utf8'))
  } catch {
    fail(400, 'invalid JSON')
  }
  if (!isPlainObject(parsed) || !assertSafeTree(parsed)) {
    fail(400, 'JSON object required')
  }
  return parsed
}

function resolveTail(pathname, mountPrefix) {
  const prefixedBase = `${mountPrefix}${CARD_VIEW_BASE_PATH}`
  if (pathname.startsWith(`${prefixedBase}/`)) {
    return pathname.slice(prefixedBase.length)
  }
  if (pathname.startsWith(`${CARD_VIEW_BASE_PATH}/`)) {
    return pathname.slice(CARD_VIEW_BASE_PATH.length)
  }
  return null
}

async function dispatchCardViewRoute(service, tail, method, searchParams, readBodyFn, signal) {
  if (tail === '/models') {
    if (method !== 'GET') fail(405, 'method not allowed', { allow: 'GET' })
    const refreshParam = searchParams.get('refresh')
    const refresh = refreshParam === '1' || refreshParam === 'true'
    return service.getModels({ refresh }, signal)
  }
  if (tail === '/decide') {
    if (method !== 'POST') fail(405, 'method not allowed', { allow: 'POST' })
    const body = await readBodyFn()
    return service.decide(body, signal)
  }
  if (tail === '/audit') {
    if (method !== 'GET') fail(405, 'method not allowed', { allow: 'GET' })
    const rawLimit = searchParams.get('limit')
    const limit = rawLimit !== null && rawLimit !== '' ? Number(rawLimit) : 50
    return service.getAudit(limit)
  }
  fail(404, 'not found')
}

/**
 * Node HTTP `(req, res)` handler for `webServer` / direct handler tests.
 * Enforces Host + same-origin `fence()` and accepts both `/api/workbench/card-view/*`
 * and `<mountPrefix>/api/workbench/card-view/*`.
 */
export function createCardInteractiveViewHandler(ctx, config = {}, existingService = null) {
  const prefix = normalizeMountPrefix(config.mountPrefix)
  const trusted = trustedHostSet(config.trustedHosts)
  const service = existingService ?? createCardInteractiveViewService(ctx, config)

  return async function handleCardInteractiveView(req, res) {
    try {
      fence(req, trusted, { requireOriginForNonGet: true })
      let url
      try {
        url = new URL(req.url ?? '', 'http://localhost')
      } catch {
        fail(400, 'invalid request URL')
      }
      const tail = resolveTail(url.pathname, prefix)
      if (!tail) fail(404, 'not found')
      const result = await dispatchCardViewRoute(
        service,
        tail,
        req.method,
        url.searchParams,
        () => readNodeJsonBody(req, MAX_REQUEST_BODY_BYTES),
        req.signal,
      )
      return send(res, 200, result)
    } catch (error) {
      if (error instanceof HostRouteError) {
        return send(res, error.status, { error: error.message }, error.headers)
      }
      return send(res, 200, {
        ok: true,
        status: 'fallback',
        mode: 'compact_text',
        driver: 'fallback',
        model: null,
        reason: 'internal_error',
        responseFingerprint: 'v1:0:0000000000000000',
        selectedBlocks: [],
        durationMs: 0,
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

/**
 * Fetch API `(request) => Response` handler for `dsh` `connection.fetch.register`
 * (authenticated via `dsh-client-connection` `/api` admission gate).
 */
export function createCardInteractiveViewFetchHandler(ctx, config = {}, existingService = null) {
  const prefix = normalizeMountPrefix(config.mountPrefix)
  const service = existingService ?? createCardInteractiveViewService(ctx, config)

  return async function handleCardInteractiveViewFetch(request) {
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
      const tail = resolveTail(url.pathname, prefix)
      if (!tail) fail(404, 'not found')
      const result = await dispatchCardViewRoute(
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
        status: 'fallback',
        mode: 'compact_text',
        driver: 'fallback',
        model: null,
        reason: 'internal_error',
        responseFingerprint: 'v1:0:0000000000000000',
        selectedBlocks: [],
        durationMs: 0,
      }, 200)
    }
  }
}

/**
 * Register Card Interactive View dual-driver decision routes on the `dsh` host:
 * - Authenticated exact Fetch routes on `ctx.connection.fetch`:
 *   `GET /api/workbench/card-view/models`,
 *   `POST /api/workbench/card-view/decide`,
 *   `GET /api/workbench/card-view/audit`
 * - Origin-fenced prefix route on `ctx.webServer`:
 *   `<mountPrefix>/api/workbench/card-view/*` (default `/thoughtdag/api/workbench/card-view/*`)
 *
 * Keeps `llm`, `settings`, and `credentials` optional (resolved lazily at call time)
 * and never accesses `ctx.sessionTitle`.
 */
export function registerCardInteractiveView(ctx, config = {}) {
  const service = createCardInteractiveViewService(ctx, config)
  const prefix = normalizeMountPrefix(config.mountPrefix)
  const disposers = []
  let connectionMounted = false

  const mountConnectionRoutes = (scope, connection) => {
    if (connectionMounted || !connection?.fetch || typeof connection.fetch.register !== 'function') {
      return
    }
    connectionMounted = true
    const fetchHandler = createCardInteractiveViewFetchHandler(ctx, config, service)
    const routeSpecs = [
      { path: CARD_VIEW_MODELS_PATH, methods: ['GET'], label: 'card interactive view: decision models discovery' },
      { path: CARD_VIEW_DECIDE_PATH, methods: ['POST'], label: 'card interactive view: card routing decision' },
      { path: CARD_VIEW_AUDIT_PATH, methods: ['GET'], label: 'card interactive view: redacted audit summary' },
    ]
    const registerOne = (spec) => connection.fetch.register({
      path: spec.path,
      methods: spec.methods,
      requestBody: 'buffered',
      fetch: fetchHandler,
    })
    for (const spec of routeSpecs) {
      if (typeof scope?.effect === 'function') {
        const d = scope.effect(() => registerOne(spec), spec.label)
        if (typeof d === 'function') disposers.push(d)
      } else {
        const d = registerOne(spec)
        if (typeof d === 'function') disposers.push(d)
      }
    }
  }

  if (typeof ctx?.inject === 'function') {
    ctx.inject(['connection'], (scope) => {
      mountConnectionRoutes(scope, safeService(scope, 'connection'))
    })
  }
  if (!connectionMounted) {
    const directConn = safeService(ctx, 'connection')
    if (directConn) {
      mountConnectionRoutes(ctx, directConn)
    }
  }

  const webServer = safeService(ctx, 'webServer')
  if (webServer && typeof webServer.register === 'function') {
    const nodeHandler = createCardInteractiveViewHandler(ctx, config, service)
    const mountWeb = () => webServer.register({
      kind: 'prefix',
      path: `${prefix}${CARD_VIEW_BASE_PATH}`,
      handler: nodeHandler,
    })
    const disposeWeb = typeof ctx?.effect === 'function'
      ? ctx.effect(mountWeb, 'workbench card interactive view')
      : mountWeb()
    if (typeof disposeWeb === 'function') disposers.push(disposeWeb)
  }

  return () => {
    for (const dispose of disposers.reverse()) {
      if (typeof dispose === 'function') dispose()
    }
  }
}
