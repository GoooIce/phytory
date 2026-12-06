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
import {
  CARD_VIEW_DEFAULT_MAX_INPUT_BYTES,
  CARD_VIEW_DEFAULT_UPGRADE_THRESHOLD,
  CARD_VIEW_MAX_BLOCKS,
  buildDecisionsApiRequest,
  buildFallbackLlmDecisionPrompt,
  buildSystemOneRequest,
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
  createDualDriverDecisionClient,
  sanitizeModelId,
  sanitizeReasonCode,
  validateDecisionControlParams,
} from './dual-driver-decision.mjs'
import {
  createDualTransportHandlers,
  failHostRoute as fail,
  isPlainObject,
  mountDualTransportRoutes,
} from './host-utils.mjs'
import {
  createRedactedJsonLedgerStore,
  resolveDefaultAuditFilePath,
} from './redacted-audit-store.mjs'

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

function createAuditLedgerStore({ filePath, maxEvents = DEFAULT_MAX_AUDIT_EVENTS }) {
  return createRedactedJsonLedgerStore({
    filePath,
    maxEvents,
    createEmpty: createEmptyAuditLedger,
    normalize: normalizeAuditLedger,
    sanitizeEvent: sanitizeAuditEvent,
    applyEvent(ledger, event) {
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
    },
    buildSummary(ledger, boundedLimit) {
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
    },
  })
}

function defaultAuditFilePath(config = {}) {
  return resolveDefaultAuditFilePath(config, 'card-view', 'audit.json')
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

    // Validate control parameters once via shared dual-driver validator (explicit HTTP 400 on bad input).
    const control = validateDecisionControlParams(body, { validateOptionalEndpoint: true })
    if (!control.ok) {
      fail(400, control.error)
    }
    const {
      strategy,
      fallbackModelOverride: overrideRoute,
      decisionModel: explicitDecisionModel,
      customEndpoint: systemOneUrl,
    } = control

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
      fallbackModelOverride: overrideRoute,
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

function buildCardViewRouteSpecs(service) {
  return [
    {
      path: CARD_VIEW_MODELS_PATH,
      methods: ['GET'],
      requestBody: 'buffered',
      label: 'card interactive view: decision models discovery',
      handle({ searchParams, signal }) {
        const refreshParam = searchParams.get('refresh')
        const refresh = refreshParam === '1' || refreshParam === 'true'
        return service.getModels({ refresh }, signal)
      },
    },
    {
      path: CARD_VIEW_DECIDE_PATH,
      methods: ['POST'],
      requestBody: 'buffered',
      label: 'card interactive view: card routing decision',
      async handle({ readBody, signal }) {
        const body = await readBody()
        return service.decide(body, signal)
      },
    },
    {
      path: CARD_VIEW_AUDIT_PATH,
      methods: ['GET'],
      requestBody: 'buffered',
      label: 'card interactive view: redacted audit summary',
      handle({ searchParams }) {
        const rawLimit = searchParams.get('limit')
        const limit = rawLimit !== null && rawLimit !== '' ? Number(rawLimit) : 50
        return service.getAudit(limit)
      },
    },
  ]
}

function buildCardViewTransportOptions(service, config = {}) {
  return {
    basePath: CARD_VIEW_BASE_PATH,
    webServerKind: 'prefix',
    webServerLabel: 'workbench card interactive view',
    routes: buildCardViewRouteSpecs(service),
    mountPrefix: config.mountPrefix,
    trustedHosts: config.trustedHosts,
    maxBodyBytes: MAX_REQUEST_BODY_BYTES,
    onUnexpectedError: () => ({
      status: 200,
      body: {
        ok: true,
        status: 'fallback',
        mode: 'compact_text',
        driver: 'fallback',
        model: null,
        reason: 'internal_error',
        responseFingerprint: 'v1:0:0000000000000000',
        selectedBlocks: [],
        durationMs: 0,
      },
    }),
  }
}

/**
 * Node HTTP `(req, res)` handler for `webServer` / direct handler tests.
 * Enforces Host + same-origin `fence()` and accepts both `/api/workbench/card-view/*`
 * and `<mountPrefix>/api/workbench/card-view/*`.
 */
export function createCardInteractiveViewHandler(ctx, config = {}, existingService = null) {
  const service = existingService ?? createCardInteractiveViewService(ctx, config)
  return createDualTransportHandlers(buildCardViewTransportOptions(service, config)).nodeHandler
}

/**
 * Fetch API `(request) => Response` handler for `dsh` `connection.fetch.register`
 * (authenticated via `dsh-client-connection` `/api` admission gate).
 */
export function createCardInteractiveViewFetchHandler(ctx, config = {}, existingService = null) {
  const service = existingService ?? createCardInteractiveViewService(ctx, config)
  return createDualTransportHandlers(buildCardViewTransportOptions(service, config)).fetchHandler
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
  return mountDualTransportRoutes(ctx, buildCardViewTransportOptions(service, config))
}
