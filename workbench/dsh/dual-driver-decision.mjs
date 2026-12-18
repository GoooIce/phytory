/**
 * Shared domain-neutral host dual-driver decision client & lightweight `ctx.llm`
 * background-AI execution engine (ADR-0013 / ADR-0015 / ADR-0018, Ticket #160).
 *
 * Shared by Card Interactive View (`card-interactive-view.mjs`), Canvas & Node
 * Semantic Titling (`canvas-title.mjs`), and Dynamic Skill Mounting
 * (`dynamic-skill-mounting.mjs`). Encapsulates:
 *   1. Primary driver: Magpie native `POST /v1/decisions` (with `GET /v1/models` +
 *      `X-Magpie-Deciders: 1` discovery, write-only `ctx.credentials` resolution, and loopback
 *      default key semantics) or custom `POST /v1/systemone` (strictly without host credentials).
 *   2. Shared lightweight `ctx.llm` runner & primitives (`createLightweightLlmRunner`,
 *      `executeLightweightLlmCall`, `consumeLlmStream`, `resolveDefaultRoute`,
 *      `selectLowestReasoningEffort`, `guardLightweightLlmResponse`, `classifyLlmFailure`,
 *      `createConcurrencySemaphore`): zero tools, lowest `reasoningEffort`, strict
 *      `maxOutputTokens` & `maxInputBytes` caps, and fail-closed tool-call/truncation guards.
 *   3. Caller-configurable single-call and end-to-end timeout budgets, concurrency limits,
 *      bounded parallel batching (`decideBatch`), shared control-parameter validation
 *      (`validateDecisionControlParams`), strict payload validation, and structured
 *      bounded `reason_code` failures with zero secret/prompt/answer leakage.
 */
import { assertSafeTree, isPlainObject, safeService } from './host-utils.mjs'

export const MAGPIE_DECIDERS_HEADER = 'X-Magpie-Deciders'

export const DUAL_DRIVER_STRATEGIES = Object.freeze([
  'auto',
  'magpie_only',
  'custom_systemone',
])

export const DUAL_DRIVER_DRIVERS = Object.freeze([
  'decisions',
  'systemone',
  'llm',
  'fallback',
])

export const DEFAULT_SYSTEMONE_MODEL = 'clef-flash'
export const DEFAULT_MAX_INPUT_BYTES = 12 * 1024
export const DEFAULT_MAX_OUTPUT_TOKENS = 256
export const DEFAULT_TIMEOUT_MS = 15_000
export const DEFAULT_DISCOVERY_TIMEOUT_MS = 8_000
export const DEFAULT_DISCOVERY_CACHE_TTL_MS = 45_000
export const DEFAULT_MAX_RESPONSE_BYTES = 2 * 1024 * 1024
export const DEFAULT_MAX_CONCURRENT = 6

const MAGPIE_SETTINGS_NS = 'llm-pi-ai'
const MAGPIE_PROVIDER_ID = 'magpie'
const DEFAULT_MAGPIE_KEY_REF = 'MAGPIE_API_KEY'
const LOCALHOST_MAGPIE_FALLBACK_KEY = 'magpie-phytory'

const STRATEGY_SET = new Set(DUAL_DRIVER_STRATEGIES)
const CREDENTIAL_REF_RE = /^[A-Za-z_][A-Za-z0-9_]*$/
const SAFE_MODEL_CHAR_RE = /[^A-Za-z0-9._:/-]/g
const STRICT_REASON_CODE_RE = /^[a-z][a-z0-9_:-]{0,63}$/
const SAFE_REASON_CHAR_RE = /[^a-z0-9_:-]/g
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F-\u009F\u00AD\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_GLOBAL_RE = /[\u0000-\u001F\u007F-\u009F\u00AD\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g
const SAFE_HEADER_NAME_RE = /^[A-Za-z0-9-]+$/
const FORBIDDEN_CUSTOM_HEADER_NAMES = new Set([
  'authorization',
  'host',
  'content-length',
  'content-type',
  'accept',
  'x-magpie-deciders',
])
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])
const DECISION_ENDPOINTS = new Set(['/v1/decisions', '/v1/systemone'])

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

function resolveBudgetTimeoutMs(raw, fallback, max = 120_000) {
  if (raw === undefined || raw === null) return fallback
  const parsed = Number(raw)
  if (!Number.isFinite(parsed)) return fallback
  if (parsed <= 0) return 0
  return Math.min(Math.floor(parsed), max)
}

function cleanShortLabel(value, maxLen = 160) {
  if (typeof value !== 'string') return ''
  return value.replace(CONTROL_CHAR_GLOBAL_RE, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLen)
}

export function truncateUtf8(text, maxBytes) {
  if (typeof text !== 'string' || maxBytes <= 0) return ''
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text
  const cps = Array.from(text)
  let low = 0
  let high = cps.length
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    const slice = cps.slice(0, mid).join('')
    if (Buffer.byteLength(slice, 'utf8') <= maxBytes) {
      low = mid
    } else {
      high = mid - 1
    }
  }
  return cps.slice(0, low).join('')
}

/**
 * Parse a strict JSON object from raw LLM text (optionally unwrapping a single
 * outer ```json ... ``` fence). Rejects non-plain objects and unsafe keys.
 */
export function parseStrictJsonObject(rawText) {
  if (typeof rawText !== 'string') return null
  const trimmed = rawText.trim()
  if (!trimmed) return null

  const tryDirect = (candidate) => {
    try {
      const parsed = JSON.parse(candidate)
      return isPlainObject(parsed) && assertSafeTree(parsed) ? parsed : null
    } catch {
      return null
    }
  }

  const direct = tryDirect(trimmed)
  if (direct) return direct

  const fenceMatch = /^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```$/i.exec(trimmed)
  if (fenceMatch) {
    return tryDirect(fenceMatch[1].trim())
  }
  return null
}

export function tryParseJsonObjectFromOutput(rawText) {
  return parseStrictJsonObject(rawText)
}

export function parseModelOverride(raw, { fieldName = 'fallbackModelOverride' } = {}) {
  if (raw === undefined || raw === null) return { ok: true, route: null }
  if (!isPlainObject(raw)) {
    return { ok: false, error: `${fieldName} must be an object with provider and model` }
  }
  const keys = Object.keys(raw).filter(k => raw[k] !== undefined && raw[k] !== null && raw[k] !== '')
  if (keys.length === 0) return { ok: true, route: null }
  const provider = typeof raw.provider === 'string' ? raw.provider.trim() : ''
  const model = typeof raw.model === 'string' ? raw.model.trim() : ''
  if (!provider || !model || CONTROL_CHAR_RE.test(provider) || CONTROL_CHAR_RE.test(model) || provider.length > 80 || model.length > 160) {
    return { ok: false, error: `${fieldName} requires non-empty provider and model strings` }
  }
  return { ok: true, route: { provider, model } }
}

/**
 * Validate dual-driver decision control parameters (`strategy`, `fallbackModelOverride`,
 * `decisionModel`, `customEndpoint`) once for both HTTP route handlers (which return HTTP 400
 * on invalid input) and direct `decide()` callers (which fail closed with `reason_code`).
 */
export function validateDecisionControlParams(input, { validateOptionalEndpoint = false } = {}) {
  if (!isPlainObject(input)) {
    return { ok: false, reason_code: 'invalid_request', failedDriver: null, error: 'request must be a JSON object' }
  }

  const rawStrategy = input.strategy === undefined || input.strategy === null || input.strategy === ''
    ? 'auto'
    : input.strategy
  if (!isValidDecisionStrategy(rawStrategy)) {
    return {
      ok: false,
      reason_code: 'invalid_strategy',
      failedDriver: null,
      error: 'strategy must be auto, magpie_only, or custom_systemone',
    }
  }
  const strategy = rawStrategy

  const overrideCheck = parseModelOverride(input.fallbackModelOverride)
  if (!overrideCheck.ok) {
    return {
      ok: false,
      reason_code: 'invalid_override',
      failedDriver: null,
      error: overrideCheck.error,
    }
  }

  let decisionModel = null
  if (input.decisionModel !== undefined && input.decisionModel !== null && input.decisionModel !== '') {
    if (typeof input.decisionModel !== 'string') {
      return {
        ok: false,
        reason_code: 'invalid_request',
        failedDriver: null,
        error: 'decisionModel must be a string',
      }
    }
    const trimmed = input.decisionModel.trim()
    if (trimmed.length > 160 || CONTROL_CHAR_RE.test(trimmed)) {
      return {
        ok: false,
        reason_code: 'invalid_request',
        failedDriver: null,
        error: 'decisionModel contains invalid characters or exceeds length limit',
      }
    }
    decisionModel = trimmed || null
  }

  let customEndpoint = null
  if (strategy === 'custom_systemone') {
    customEndpoint = normalizeSystemOneUrl(input.customEndpoint)
    if (!customEndpoint) {
      return {
        ok: false,
        reason_code: 'invalid_endpoint',
        failedDriver: 'systemone',
        error: 'customEndpoint must be a valid http(s) URL without embedded credentials',
      }
    }
  } else if (
    validateOptionalEndpoint
    && input.customEndpoint !== undefined
    && input.customEndpoint !== null
    && input.customEndpoint !== ''
  ) {
    if (!normalizeSystemOneUrl(input.customEndpoint)) {
      return {
        ok: false,
        reason_code: 'invalid_endpoint',
        failedDriver: 'systemone',
        error: 'customEndpoint must be a valid http(s) URL without embedded credentials',
      }
    }
  }

  return {
    ok: true,
    strategy,
    fallbackModelOverride: overrideCheck.route,
    decisionModel,
    customEndpoint,
  }
}

export function isValidDecisionStrategy(value) {
  return typeof value === 'string' && STRATEGY_SET.has(value)
}

export function sanitizeModelId(model) {
  if (typeof model !== 'string') return null
  const cleaned = model.trim().replace(SAFE_MODEL_CHAR_RE, '').slice(0, 120)
  return cleaned || null
}

/**
 * Sanitize an internal reason string into a bounded lowercase token (`<= 64` chars).
 */
export function sanitizeReasonCode(reason, fallback = 'unknown') {
  if (typeof reason !== 'string') return fallback
  const cleaned = reason.trim().toLowerCase().replace(SAFE_REASON_CHAR_RE, '_').replace(/_+/g, '_').slice(0, 64)
  return cleaned || fallback
}

/**
 * Validate caller/validator-supplied reason codes strictly so raw exception text,
 * prompts, or secrets can never sneak into structured `reason_code` fields.
 */
function sanitizeExternalReasonCode(raw, fallback = 'validation_failed') {
  if (typeof raw !== 'string') return fallback
  const trimmed = raw.trim()
  if (!STRICT_REASON_CODE_RE.test(trimmed)) return fallback
  return trimmed
}

export function extractResponseUsage(payload) {
  const raw = isPlainObject(payload?.usage) ? payload.usage : null
  if (!raw) return { inputTokens: 0, outputTokens: 0 }
  const inputTokens = toNonNegativeInt(
    raw.input_tokens ?? raw.inputTokens ?? raw.prompt_tokens ?? raw.promptTokens ?? 0,
  )
  const outputTokens = toNonNegativeInt(
    raw.output_tokens ?? raw.outputTokens ?? raw.completion_tokens ?? raw.completionTokens ?? 0,
  )
  return { inputTokens, outputTokens }
}

// --- Safe HTTP URL validation & normalization ---

function parseSafeHttpUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return null
  const trimmed = rawUrl.trim()
  if (!trimmed || trimmed.length > 2048 || CONTROL_CHAR_RE.test(trimmed)) return null
  let parsed
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
  if (parsed.username || parsed.password) return null
  if (parsed.search || parsed.hash) return null
  if (!parsed.hostname) return null
  const cleanPath = parsed.pathname.replace(/\/+$/, '')
  return {
    origin: parsed.origin,
    hostname: parsed.hostname.toLowerCase(),
    cleanPath,
    base: `${parsed.origin}${cleanPath}`,
  }
}

function isLoopbackHost(hostname) {
  return typeof hostname === 'string' && LOOPBACK_HOSTS.has(hostname.toLowerCase())
}

export function normalizeMagpieModelsUrl(rawBaseURL) {
  const parsed = parseSafeHttpUrl(rawBaseURL)
  if (!parsed) return null
  if (/\/v1\/models$/i.test(parsed.cleanPath)) return parsed.base
  if (/\/v1$/i.test(parsed.cleanPath)) return `${parsed.base}/models`
  return `${parsed.base}/v1/models`
}

export function normalizeMagpieDecisionsUrl(rawBaseURL) {
  const parsed = parseSafeHttpUrl(rawBaseURL)
  if (!parsed) return null
  if (/\/v1\/decisions$/i.test(parsed.cleanPath)) return parsed.base
  if (/\/v1$/i.test(parsed.cleanPath)) return `${parsed.base}/decisions`
  return `${parsed.base}/v1/decisions`
}

export function normalizeSystemOneUrl(rawEndpoint) {
  const parsed = parseSafeHttpUrl(rawEndpoint)
  if (!parsed) return null
  if (/\/v1\/systemone$/i.test(parsed.cleanPath)) return parsed.base
  if (/\/v1$/i.test(parsed.cleanPath)) return `${parsed.base}/systemone`
  return `${parsed.base}/v1/systemone`
}

// --- Magpie model filtering ---

export function filterMagpieDecisionModels(payload) {
  const list = Array.isArray(payload?.data) ? payload.data : []
  const seen = new Set()
  const out = []

  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue
    const rawEndpoints = Array.isArray(entry.native_endpoints)
      ? entry.native_endpoints
      : (Array.isArray(entry.nativeEndpoints) ? entry.nativeEndpoints : [])
    const normalizedEndpoints = []
    for (const ep of rawEndpoints) {
      if (typeof ep !== 'string') continue
      const cleanedEp = ep.trim()
      if (!cleanedEp || cleanedEp.length > 64 || CONTROL_CHAR_RE.test(cleanedEp)) continue
      if (!normalizedEndpoints.includes(cleanedEp)) {
        normalizedEndpoints.push(cleanedEp)
      }
      if (normalizedEndpoints.length >= 8) break
    }

    const isDecision = (
      entry.kind === 'decision'
      || normalizedEndpoints.some(ep => DECISION_ENDPOINTS.has(ep))
    )
    if (!isDecision) continue

    const rawId = typeof entry.id === 'string' ? entry.id.trim() : ''
    if (!rawId || rawId.length > 160 || CONTROL_CHAR_RE.test(rawId)) continue
    if (seen.has(rawId)) continue
    seen.add(rawId)

    const name = cleanShortLabel(entry.name ?? entry.display_name ?? entry.displayName ?? rawId, 160) || rawId
    const provider = cleanShortLabel(entry.provider ?? entry.owned_by ?? entry.ownedBy ?? MAGPIE_PROVIDER_ID, 80) || MAGPIE_PROVIDER_ID
    const isGroup = Boolean(entry.is_group ?? entry.isGroup ?? entry.type === 'group')
    const endpoints = normalizedEndpoints.length > 0 ? normalizedEndpoints : ['/v1/decisions']

    out.push({
      id: rawId,
      name,
      provider,
      isGroup,
      endpoints,
    })
  }

  return out
}

// --- Host-side Magpie profile & write-only credential resolution ---

function sanitizeCustomHeaders(rawHeaders) {
  if (!isPlainObject(rawHeaders)) return {}
  const out = {}
  for (const [key, val] of Object.entries(rawHeaders)) {
    if (typeof key !== 'string' || typeof val !== 'string') continue
    const k = key.trim()
    const v = val.trim()
    if (!k || !v || k.length > 80 || v.length > 512) continue
    if (!SAFE_HEADER_NAME_RE.test(k)) continue
    if (FORBIDDEN_CUSTOM_HEADER_NAMES.has(k.toLowerCase())) continue
    if (/[\r\n\0]/.test(v)) continue
    out[k] = v
  }
  return out
}

function normalizeCredentialRef(rawRef) {
  if (typeof rawRef === 'string') {
    const trimmed = rawRef.trim()
    if (CREDENTIAL_REF_RE.test(trimmed)) return trimmed
  }
  if (rawRef && typeof rawRef === 'object' && typeof rawRef.value === 'string') {
    const trimmed = rawRef.value.trim()
    if (CREDENTIAL_REF_RE.test(trimmed)) return trimmed
  }
  return DEFAULT_MAGPIE_KEY_REF
}

function extractPiAiNamespaceValue(described) {
  if (!described) return null
  if (Array.isArray(described)) {
    const hit = described.find(entry => entry?.ns === MAGPIE_SETTINGS_NS)
    return hit?.value ?? hit?.user ?? hit?.base ?? null
  }
  if (isPlainObject(described)) {
    if (Array.isArray(described.namespaces)) {
      const hit = described.namespaces.find(entry => entry?.ns === MAGPIE_SETTINGS_NS)
      return hit?.value ?? hit?.user ?? hit?.base ?? null
    }
    if (isPlainObject(described.value) && Array.isArray(described.value.namespaces)) {
      const hit = described.value.namespaces.find(entry => entry?.ns === MAGPIE_SETTINGS_NS)
      return hit?.value ?? hit?.user ?? hit?.base ?? null
    }
    if (isPlainObject(described.providers)) {
      return described
    }
  }
  return null
}

function normalizeMagpieProfileRecord(rawProfile) {
  if (!rawProfile || typeof rawProfile !== 'object') return null
  const rawBase = typeof rawProfile.baseURL === 'string'
    ? rawProfile.baseURL
    : (typeof rawProfile.baseUrl === 'string' ? rawProfile.baseUrl : '')
  const parsed = parseSafeHttpUrl(rawBase)
  if (!parsed) return null
  const modelsUrl = normalizeMagpieModelsUrl(rawBase)
  const decisionsUrl = normalizeMagpieDecisionsUrl(rawBase)
  if (!modelsUrl || !decisionsUrl) return null
  return {
    baseURL: parsed.base,
    origin: parsed.origin,
    hostname: parsed.hostname,
    modelsUrl,
    decisionsUrl,
    apiKeyEnv: normalizeCredentialRef(rawProfile.apiKeyEnv),
    headers: sanitizeCustomHeaders(rawProfile.headers),
    ...(typeof rawProfile.resolveApiKey === 'function' ? { resolveApiKey: rawProfile.resolveApiKey } : {}),
  }
}

async function resolveMagpieProfileInternal(ctx, config) {
  if (typeof config.resolveMagpieProfile === 'function') {
    try {
      const custom = await config.resolveMagpieProfile(ctx)
      return normalizeMagpieProfileRecord(custom)
    } catch {
      return null
    }
  }

  const settings = safeService(ctx, 'settings')
  if (!settings) return null

  let piAiValue = null
  if (typeof settings.describe === 'function') {
    try {
      const described = await settings.describe({ redactSecrets: true })
      piAiValue = extractPiAiNamespaceValue(described)
    } catch {
      piAiValue = null
    }
  }
  if (!piAiValue && typeof settings.get === 'function') {
    try {
      const got = await settings.get(MAGPIE_SETTINGS_NS)
      piAiValue = extractPiAiNamespaceValue(got) ?? (isPlainObject(got) ? got : null)
    } catch {
      piAiValue = null
    }
  }
  if (!piAiValue && typeof settings.read === 'function') {
    try {
      const readVal = await settings.read(MAGPIE_SETTINGS_NS)
      piAiValue = extractPiAiNamespaceValue(readVal) ?? (isPlainObject(readVal) ? readVal : null)
    } catch {
      piAiValue = null
    }
  }

  const providers = isPlainObject(piAiValue?.providers) ? piAiValue.providers : null
  const rawMagpie = providers ? providers[MAGPIE_PROVIDER_ID] : null
  return normalizeMagpieProfileRecord(rawMagpie)
}

function sanitizeUsableApiKey(raw) {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || /[\r\n\0]/.test(trimmed)) return null
  return trimmed
}

async function resolveMagpieApiKey(ctx, profile) {
  if (!profile) return null
  const ref = profile.apiKeyEnv || DEFAULT_MAGPIE_KEY_REF

  const credentials = safeService(ctx, 'credentials')
  if (credentials && typeof credentials.resolve === 'function') {
    try {
      const hit = await credentials.resolve(ref)
      const extracted = typeof hit === 'string'
        ? hit
        : (hit && typeof hit === 'object' ? hit.value : null)
      const usable = sanitizeUsableApiKey(extracted)
      if (usable) return usable
    } catch {
      // Fail safely to absent key; caller handles localhost fallback or unauthenticated probe.
    }
  }

  if (typeof profile.resolveApiKey === 'function') {
    try {
      const hookKey = await profile.resolveApiKey(ref)
      const extracted = typeof hookKey === 'string'
        ? hookKey
        : (hookKey && typeof hookKey === 'object' ? hookKey.value : null)
      const usable = sanitizeUsableApiKey(extracted)
      if (usable) return usable
    } catch {
      // Ignore resolver error
    }
  }

  return null
}

function buildMagpieAuthHeaders(profile, apiKey, extraHeaders = {}) {
  const headers = {
    ...(profile.headers ?? {}),
    ...extraHeaders,
  }
  if (apiKey) {
    headers.authorization = `Bearer ${apiKey}`
  } else if (isLoopbackHost(profile.hostname)) {
    headers.authorization = `Bearer ${LOCALHOST_MAGPIE_FALLBACK_KEY}`
  }
  return headers
}

// --- Bounded HTTP JSON client ---

function createTimeoutError(timeoutMs, code = 'DUAL_DRIVER_TIMEOUT') {
  const err = new Error(`dual-driver-decision: request timed out after ${timeoutMs}ms`)
  err.code = code
  return err
}

function createAbortedError(code = 'DUAL_DRIVER_ABORTED') {
  const err = new Error('dual-driver-decision: request aborted')
  err.code = code
  return err
}

function isTimeoutError(error) {
  const code = typeof error?.code === 'string' ? error.code : ''
  return code === 'DUAL_DRIVER_TIMEOUT' || code === 'TIMEOUT' || error?.name === 'TimeoutError'
}

/**
 * Create a shared end-to-end timeout budget with an `AbortSignal` suitable for
 * multi-step or parallel staged decisions (e.g. Stage-1 + Stage-2 skill routing).
 * Always call `dispose()` in a `finally` block so timers and listeners are released.
 */
export function createDecisionBudget(totalTimeoutMs, parentSignal = null) {
  const boundedMs = Math.max(0, Math.floor(Number.isFinite(Number(totalTimeoutMs)) ? Number(totalTimeoutMs) : DEFAULT_TIMEOUT_MS))
  const deadlineMs = Date.now() + boundedMs
  const controller = new AbortController()
  let timedOut = false
  let aborted = false
  let timer = null
  let disposed = false

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  const onParentAbort = () => {
    if (controller.signal.aborted) return
    clearTimer()
    const reason = parentSignal?.reason
    if (isTimeoutError(reason)) {
      timedOut = true
      controller.abort(reason)
    } else {
      aborted = true
      controller.abort(createAbortedError())
    }
  }

  if (parentSignal) {
    if (parentSignal.aborted) {
      onParentAbort()
    } else {
      parentSignal.addEventListener('abort', onParentAbort, { once: true })
    }
  }

  if (!controller.signal.aborted) {
    if (boundedMs <= 0) {
      timedOut = true
      controller.abort(createTimeoutError(0))
    } else {
      timer = setTimeout(() => {
        timer = null
        if (controller.signal.aborted) return
        timedOut = true
        controller.abort(createTimeoutError(boundedMs))
      }, boundedMs)
    }
  }

  return {
    signal: controller.signal,
    deadlineMs,
    remainingMs() {
      if (controller.signal.aborted) return 0
      return Math.max(0, deadlineMs - Date.now())
    },
    isTimedOut: () => timedOut || (!aborted && !disposed && Date.now() >= deadlineMs),
    isAborted: () => aborted,
    dispose() {
      if (disposed) return
      disposed = true
      clearTimer()
      if (parentSignal) {
        parentSignal.removeEventListener('abort', onParentAbort)
      }
    },
  }
}

export function createConcurrencySemaphore(maxConcurrent) {
  let active = 0
  const waiters = []

  return {
    activeCount: () => active,
    tryAcquire() {
      if (active < maxConcurrent && waiters.length === 0) {
        active += 1
        return true
      }
      return false
    },
    acquire(signal) {
      if (signal?.aborted) {
        return Promise.reject(signal.reason instanceof Error ? signal.reason : createAbortedError())
      }
      if (active < maxConcurrent && waiters.length === 0) {
        active += 1
        return Promise.resolve()
      }
      return new Promise((resolveAcquire, rejectAcquire) => {
        const entry = {
          settled: false,
          resolve: () => {
            if (entry.settled) return
            entry.settled = true
            if (signal) signal.removeEventListener('abort', onAbort)
            resolveAcquire()
          },
          onAbort: null,
        }
        const onAbort = () => {
          if (entry.settled) return
          entry.settled = true
          const idx = waiters.indexOf(entry)
          if (idx >= 0) waiters.splice(idx, 1)
          rejectAcquire(signal?.reason instanceof Error ? signal.reason : createAbortedError())
        }
        entry.onAbort = onAbort
        waiters.push(entry)
        if (signal) {
          signal.addEventListener('abort', onAbort, { once: true })
        }
      })
    },
    release() {
      while (waiters.length > 0) {
        const next = waiters.shift()
        if (next && !next.settled) {
          next.resolve()
          return
        }
      }
      active = Math.max(0, active - 1)
    },
  }
}

async function readBoundedResponseText(response, maxBytes) {
  const declared = Number(response.headers?.get?.('content-length') ?? NaN)
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel?.().catch(() => {})
    const err = new Error('response exceeded byte limit')
    err.code = 'DUAL_DRIVER_RESPONSE_TOO_LARGE'
    throw err
  }
  if (!response.body || typeof response.body.getReader !== 'function') {
    const text = await response.text()
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      const err = new Error('response exceeded byte limit')
      err.code = 'DUAL_DRIVER_RESPONSE_TOO_LARGE'
      throw err
    }
    return text
  }
  const reader = response.body.getReader()
  const chunks = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        const err = new Error('response exceeded byte limit')
        err.code = 'DUAL_DRIVER_RESPONSE_TOO_LARGE'
        throw err
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks, total).toString('utf8')
}

function classifyHttpError(error) {
  const code = typeof error?.code === 'string' ? error.code : ''
  if (isTimeoutError(error)) {
    return { status: 'error', reason: 'timeout' }
  }
  if (code === 'DUAL_DRIVER_ABORTED' || code === 'ABORTED' || error?.name === 'AbortError') {
    return { status: 'error', reason: 'aborted' }
  }
  if (code === 'DUAL_DRIVER_RESPONSE_TOO_LARGE') {
    return { status: 'error', reason: 'response_too_large' }
  }
  if (code === 'DUAL_DRIVER_INVALID_JSON') {
    return { status: 'fallback', reason: 'invalid_json' }
  }
  if (code === 'DUAL_DRIVER_HTTP_ERROR') {
    const httpStatus = Number.isInteger(error?.httpStatus) && error.httpStatus >= 100 && error.httpStatus <= 599
      ? error.httpStatus
      : 0
    return { status: 'error', reason: httpStatus > 0 ? `upstream_http_${httpStatus}` : 'upstream_http_error' }
  }
  return { status: 'error', reason: 'unreachable' }
}

async function fetchBoundedJson({
  fetchFn,
  url,
  method = 'GET',
  headers = {},
  body = undefined,
  timeoutMs,
  maxResponseBytes,
  parentSignal,
}) {
  const hasTimeout = typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0
  const boundedTimeout = hasTimeout ? Math.max(1, Math.floor(timeoutMs)) : null
  const controller = new AbortController()
  const timer = boundedTimeout !== null
    ? setTimeout(() => {
        controller.abort(createTimeoutError(boundedTimeout))
      }, boundedTimeout)
    : null

  const onParentAbort = () => {
    const reason = parentSignal?.reason
    controller.abort(isTimeoutError(reason) ? reason : createAbortedError())
  }
  if (parentSignal) {
    if (parentSignal.aborted) onParentAbort()
    else parentSignal.addEventListener('abort', onParentAbort, { once: true })
  }

  try {
    controller.signal.throwIfAborted()
    const response = await fetchFn(url, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: controller.signal,
    })
    if (!response.ok) {
      await response.body?.cancel?.().catch(() => {})
      const err = new Error(`upstream HTTP ${response.status}`)
      err.code = 'DUAL_DRIVER_HTTP_ERROR'
      err.httpStatus = response.status
      throw err
    }
    const rawText = await readBoundedResponseText(response, maxResponseBytes)
    let parsed
    try {
      parsed = JSON.parse(rawText)
    } catch {
      const err = new Error('upstream returned invalid JSON')
      err.code = 'DUAL_DRIVER_INVALID_JSON'
      throw err
    }
    if (!parsed || typeof parsed !== 'object' || !assertSafeTree(parsed)) {
      const err = new Error('upstream JSON payload rejected')
      err.code = 'DUAL_DRIVER_INVALID_JSON'
      throw err
    }
    return parsed
  } catch (error) {
    if (controller.signal.aborted && controller.signal.reason instanceof Error) {
      throw controller.signal.reason
    }
    throw error
  } finally {
    if (timer !== null) clearTimeout(timer)
    if (parentSignal) {
      parentSignal.removeEventListener('abort', onParentAbort)
    }
  }
}

function normalizeValidatorResult(raw, defaultUsage) {
  if (!isPlainObject(raw)) {
    return { ok: false, reason_code: 'validation_failed', usage: defaultUsage }
  }
  const usage = isPlainObject(raw.usage)
    ? {
        inputTokens: toNonNegativeInt(raw.usage.inputTokens),
        outputTokens: toNonNegativeInt(raw.usage.outputTokens),
      }
    : defaultUsage
  if (raw.ok === true) {
    return {
      ok: true,
      value: raw.value,
      ...(isPlainObject(raw.meta) ? { meta: raw.meta } : {}),
      usage,
    }
  }
  return {
    ok: false,
    reason_code: sanitizeExternalReasonCode(raw.reason_code ?? raw.reason, 'validation_failed'),
    usage,
  }
}

function buildDriverRequestBody(spec, targetModel, maxInputBytes) {
  if (!spec || typeof spec !== 'object') return null
  if (typeof spec.buildRequest === 'function') {
    try {
      const built = spec.buildRequest({ model: targetModel, maxInputBytes })
      return isPlainObject(built) ? built : null
    } catch {
      return null
    }
  }
  if (isPlainObject(spec.request)) {
    return { model: targetModel, ...spec.request }
  }
  return null
}

function buildLlmPromptPayload(spec, route, maxInputBytes) {
  if (!spec || typeof spec !== 'object') return null
  let raw = null
  if (typeof spec.buildPrompt === 'function') {
    try {
      raw = spec.buildPrompt({ maxInputBytes, route })
    } catch {
      return null
    }
  } else if (typeof spec.system === 'string' || typeof spec.userPrompt === 'string') {
    raw = spec
  }
  if (!isPlainObject(raw)) return null
  const system = typeof raw.system === 'string' ? raw.system : ''
  const userPrompt = typeof raw.userPrompt === 'string' ? raw.userPrompt : ''
  if (!system && !userPrompt) return null
  return { system, userPrompt }
}

function invokeSafeValidator(validator, payload, context, defaultUsage) {
  if (typeof validator !== 'function') {
    return { ok: true, value: payload, usage: defaultUsage }
  }
  try {
    return normalizeValidatorResult(validator(payload, context), defaultUsage)
  } catch {
    return { ok: false, reason_code: 'validation_failed', usage: defaultUsage }
  }
}

// --- Lightweight ctx.llm execution primitives & runner (zero tools, lowest reasoningEffort) ---

export function selectLowestReasoningEffort(modelInfo) {
  const efforts = modelInfo?.reasoning?.efforts
  if (!Array.isArray(efforts) || efforts.length === 0) return undefined
  const first = efforts[0]
  if (typeof first === 'string' && first.trim()) return first.trim()
  if (first && typeof first === 'object' && typeof first.id === 'string' && first.id.trim()) {
    return first.id.trim()
  }
  return undefined
}

export async function resolveDefaultRoute(ctx, llm, config = {}) {
  if (typeof config.provider === 'string' && config.provider.trim() && typeof config.model === 'string' && config.model.trim()) {
    return { provider: config.provider.trim(), model: config.model.trim() }
  }

  let registeredProviders = null
  if (typeof llm.listProviders === 'function') {
    try {
      const list = await llm.listProviders()
      if (Array.isArray(list)) {
        registeredProviders = list
          .map(item => (typeof item === 'string' ? item : item?.id))
          .filter(id => typeof id === 'string' && id.trim() !== '')
      }
    } catch {
      registeredProviders = null
    }
  }

  const providerAllowed = (providerId) => (
    !registeredProviders || registeredProviders.length === 0 || registeredProviders.includes(providerId)
  )

  const defaultModelSvc = safeService(ctx, 'agentDefaultModel')
  if (defaultModelSvc && typeof defaultModelSvc.currentSelection === 'function') {
    try {
      const sel = defaultModelSvc.currentSelection()
      if (
        sel
        && typeof sel.provider === 'string' && sel.provider.trim()
        && typeof sel.model === 'string' && sel.model.trim()
        && providerAllowed(sel.provider.trim())
      ) {
        return { provider: sel.provider.trim(), model: sel.model.trim() }
      }
    } catch { /* fall through */ }
  }

  const modelController = safeService(ctx, 'modelController')
  const sessionController = safeService(ctx, 'sessionController')
  const fetchCatalog = (modelController && typeof modelController.catalog === 'function')
    ? () => modelController.catalog()
    : (sessionController && typeof sessionController.modelCatalog === 'function')
      ? () => sessionController.modelCatalog()
      : null
  if (fetchCatalog) {
    try {
      const catalog = await fetchCatalog()
      const catDef = catalog?.default
      if (
        catDef
        && typeof catDef.provider === 'string' && catDef.provider.trim()
        && typeof catDef.model === 'string' && catDef.model.trim()
        && providerAllowed(catDef.provider.trim())
      ) {
        return { provider: catDef.provider.trim(), model: catDef.model.trim() }
      }
      for (const group of Array.isArray(catalog?.groups) ? catalog.groups : []) {
        const providerId = typeof group?.id === 'string' ? group.id.trim() : ''
        if (!providerId || !providerAllowed(providerId)) continue
        const firstModel = Array.isArray(group.models) ? group.models.find(m => typeof m?.id === 'string' && m.id.trim()) : null
        if (firstModel) return { provider: providerId, model: firstModel.id.trim() }
      }
    } catch { /* fall through */ }
  }

  if (Array.isArray(registeredProviders) && typeof llm.listModels === 'function') {
    for (const providerId of registeredProviders) {
      try {
        const models = await llm.listModels(providerId)
        const first = Array.isArray(models)
          ? models.find(m => typeof m?.id === 'string' && m.id.trim() !== '')
          : null
        if (first) return { provider: providerId, model: first.id.trim() }
      } catch { /* try next provider */ }
    }
  }

  return null
}

export function normalizeUsage(raw) {
  if (!raw || typeof raw !== 'object') return { inputTokens: 0, outputTokens: 0 }
  const uncachedIn = toNonNegativeInt(raw.inputTokens ?? raw.input_tokens)
  const cacheRead = toNonNegativeInt(raw.cacheReadTokens ?? raw.cache_read_tokens ?? raw.cache_read_input_tokens)
  const cacheWrite = toNonNegativeInt(raw.cacheWriteTokens ?? raw.cache_write_tokens ?? raw.cache_creation_input_tokens)
  const outputTokens = toNonNegativeInt(raw.outputTokens ?? raw.output_tokens)
  return {
    inputTokens: uncachedIn + cacheRead + cacheWrite,
    outputTokens,
  }
}

export function raceWithSignal(promise, signal) {
  if (!signal) return promise
  if (signal.aborted) {
    return Promise.reject(signal.reason instanceof Error ? signal.reason : createTimeoutError(0))
  }
  return new Promise((resolvePromise, rejectPromise) => {
    const onAbort = () => {
      rejectPromise(signal.reason instanceof Error ? signal.reason : createTimeoutError(0))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    Promise.resolve(promise).then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolvePromise(value)
      },
      (err) => {
        signal.removeEventListener('abort', onAbort)
        rejectPromise(err)
      },
    )
  })
}

export async function consumeLlmStream(iterable, signal) {
  const partials = new Map()
  const order = []
  let usage = { inputTokens: 0, outputTokens: 0 }
  let finish = { kind: 'stop' }
  let sawToolCall = false

  const ensurePartial = (index, blockType) => {
    let entry = partials.get(index)
    if (!entry) {
      entry = { blockType, text: '', block: null }
      partials.set(index, entry)
      order.push(index)
    }
    return entry
  }

  const iterator = iterable[Symbol.asyncIterator]()
  let completed = false
  try {
    for (;;) {
      signal?.throwIfAborted()
      const step = await raceWithSignal(iterator.next(), signal)
      if (step.done) {
        completed = true
        break
      }
      const chunk = step.value
      if (!chunk || typeof chunk !== 'object') continue
      const idx = Number.isInteger(chunk.index) ? chunk.index : 0
      switch (chunk.type) {
        case 'block-start':
          ensurePartial(idx, chunk.blockType ?? 'text')
          break
        case 'text-delta': {
          const entry = ensurePartial(idx, 'text')
          if (!entry.block && typeof chunk.text === 'string') {
            entry.text += chunk.text
          }
          break
        }
        case 'reasoning-delta':
          ensurePartial(idx, 'reasoning')
          break
        case 'tool-call-delta':
          sawToolCall = true
          ensurePartial(idx, 'tool-call')
          break
        case 'block-end': {
          const blockType = chunk.block?.type ?? 'text'
          if (blockType === 'tool-call') sawToolCall = true
          const entry = ensurePartial(idx, blockType)
          if (!entry.block && chunk.block) entry.block = chunk.block
          break
        }
        case 'usage':
          usage = normalizeUsage(chunk.usage)
          break
        case 'finish':
          if (chunk.reason && typeof chunk.reason === 'object') {
            finish = chunk.reason
          }
          break
        default:
          break
      }
    }
  } finally {
    if (!completed && typeof iterator.return === 'function') {
      void Promise.resolve().then(() => iterator.return()).catch(() => {})
    }
  }

  if (finish.kind === 'error' || finish.kind === 'aborted') {
    const err = new Error(finish.failure?.message || `LLM stream finished with ${finish.kind}`)
    err.code = finish.failure?.code || (finish.kind === 'aborted' ? 'DUAL_DRIVER_ABORTED' : 'DUAL_DRIVER_LLM_ERROR')
    throw err
  }

  const textParts = []
  for (const idx of order) {
    const entry = partials.get(idx)
    if (!entry) continue
    if (entry.block) {
      if (entry.block.type === 'tool-call') sawToolCall = true
      if (entry.block.type === 'text' && typeof entry.block.text === 'string') {
        textParts.push(entry.block.text)
      }
    } else if (entry.blockType === 'text' && entry.text) {
      textParts.push(entry.text)
    }
  }

  return {
    text: textParts.join('\n'),
    usage,
    finish,
    sawToolCall,
  }
}

export async function executeLightweightLlmCall({
  llm,
  route,
  system,
  userPrompt,
  maxInputBytes,
  maxOutputTokens,
  timeoutMs,
  parentSignal,
}) {
  const boundedUserPrompt = truncateUtf8(userPrompt, maxInputBytes)
  const hasTimeout = typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0
  const boundedTimeout = hasTimeout ? Math.max(1, Math.floor(timeoutMs)) : null
  const controller = new AbortController()
  const timer = boundedTimeout !== null
    ? setTimeout(() => {
        controller.abort(createTimeoutError(boundedTimeout))
      }, boundedTimeout)
    : null

  const onParentAbort = () => {
    const reason = parentSignal?.reason
    controller.abort(isTimeoutError(reason) ? reason : createAbortedError())
  }
  if (parentSignal) {
    if (parentSignal.aborted) onParentAbort()
    else parentSignal.addEventListener('abort', onParentAbort, { once: true })
  }

  try {
    controller.signal.throwIfAborted()
    const messages = [{
      role: 'user',
      content: [{ type: 'text', text: boundedUserPrompt }],
    }]

    if (typeof llm.prepareCall === 'function') {
      const prepared = await raceWithSignal(
        llm.prepareCall(
          {
            provider: route.provider,
            model: route.model,
            maxTokens: maxOutputTokens,
          },
          controller.signal,
          (controls, modelInfo) => {
            const lowestEffort = selectLowestReasoningEffort(modelInfo)
            return lowestEffort !== undefined
              ? { ...controls, reasoningEffort: lowestEffort }
              : { ...controls }
          },
        ),
        controller.signal,
      )
      controller.signal.throwIfAborted()
      const resolvedConfig = isPlainObject(prepared?.config)
        ? prepared.config
        : { provider: route.provider, model: route.model, maxTokens: maxOutputTokens }
      const options = {
        ...resolvedConfig,
        messages,
        system,
        signal: controller.signal,
      }
      if (typeof prepared?.stream !== 'function') {
        throw new Error('prepared LLM call missing stream function')
      }
      const stream = prepared.stream(options)
      const assembled = await consumeLlmStream(stream, controller.signal)
      return {
        ...assembled,
        modelId: `${resolvedConfig.provider ?? route.provider}/${resolvedConfig.model ?? route.model}`,
      }
    }

    if (typeof llm.stream === 'function') {
      const options = {
        provider: route.provider,
        model: route.model,
        maxTokens: maxOutputTokens,
        messages,
        system,
        signal: controller.signal,
      }
      const stream = llm.stream(options)
      const assembled = await consumeLlmStream(stream, controller.signal)
      return {
        ...assembled,
        modelId: `${route.provider}/${route.model}`,
      }
    }

    const noStreamErr = new Error('LLM service does not expose prepareCall or stream')
    noStreamErr.code = 'DUAL_DRIVER_LLM_UNAVAILABLE'
    throw noStreamErr
  } catch (error) {
    if (controller.signal.aborted && controller.signal.reason instanceof Error) {
      throw controller.signal.reason
    }
    throw error
  } finally {
    if (timer !== null) clearTimeout(timer)
    if (parentSignal) {
      parentSignal.removeEventListener('abort', onParentAbort)
    }
  }
}

export function guardLightweightLlmResponse(llmRes) {
  if (llmRes?.sawToolCall || llmRes?.finish?.kind === 'tool-calls') {
    return { ok: false, reason_code: 'tool_calls_rejected' }
  }
  if (llmRes?.finish?.kind === 'max-tokens') {
    return { ok: false, reason_code: 'max_tokens_truncated' }
  }
  return { ok: true }
}

export function classifyLlmFailure(error) {
  const code = typeof error?.code === 'string' ? error.code : ''
  if (isTimeoutError(error)) {
    return { status: 'error', reason: 'timeout' }
  }
  if (code === 'DUAL_DRIVER_ABORTED' || code === 'ABORTED' || error?.name === 'AbortError') {
    return { status: 'error', reason: 'llm_aborted' }
  }
  if (code === 'DUAL_DRIVER_LLM_UNAVAILABLE') {
    return { status: 'fallback', reason: 'llm_unavailable' }
  }
  return { status: 'error', reason: 'llm_error' }
}

/**
 * Shared lightweight `ctx.llm` background-AI runner (zero tools, lowest reasoningEffort,
 * bounded input/output/timeout, fail-fast concurrency semaphore, and fail-closed
 * `sawToolCall` / `max-tokens` guards). Used by background services such as `canvas-title.mjs`.
 */
export function createLightweightLlmRunner(ctx, config = {}) {
  const maxInputBytes = toPositiveInt(config.maxInputBytes, DEFAULT_MAX_INPUT_BYTES, 128 * 1024)
  const maxOutputTokens = toPositiveInt(config.maxOutputTokens, DEFAULT_MAX_OUTPUT_TOKENS, 2048)
  const defaultTimeoutMs = toPositiveInt(config.timeoutMs, DEFAULT_TIMEOUT_MS, 120_000)
  const maxConcurrent = toPositiveInt(config.maxConcurrent, 2, 32)
  const semaphore = createConcurrencySemaphore(maxConcurrent)

  async function runWithSlot({ overrideRoute = null, signal = null } = {}, work) {
    const llm = safeService(ctx, 'llm')
    if (!llm || (typeof llm.prepareCall !== 'function' && typeof llm.stream !== 'function')) {
      return {
        ok: false,
        phase: 'preflight',
        status: 'fallback',
        reason: 'llm_unavailable',
        model: null,
        usage: { inputTokens: 0, outputTokens: 0 },
      }
    }

    const route = overrideRoute ?? await resolveDefaultRoute(ctx, llm, config)
    if (!route) {
      return {
        ok: false,
        phase: 'preflight',
        status: 'fallback',
        reason: 'no_model_available',
        model: null,
        usage: { inputTokens: 0, outputTokens: 0 },
      }
    }

    const routeModelId = `${route.provider}/${route.model}`
    if (!semaphore.tryAcquire()) {
      return {
        ok: false,
        phase: 'preflight',
        status: 'fallback',
        reason: 'concurrency_limit',
        model: routeModelId,
        usage: { inputTokens: 0, outputTokens: 0 },
      }
    }

    let lastModelId = routeModelId
    const totalUsage = { inputTokens: 0, outputTokens: 0 }

    const call = async ({
      system,
      userPrompt,
      timeoutMs: reqTimeoutMs = defaultTimeoutMs,
      maxInputBytes: reqMaxInputBytes = maxInputBytes,
      maxOutputTokens: reqMaxOutputTokens = maxOutputTokens,
    }) => {
      const response = await executeLightweightLlmCall({
        llm,
        route,
        system,
        userPrompt,
        maxInputBytes: reqMaxInputBytes,
        maxOutputTokens: reqMaxOutputTokens,
        timeoutMs: reqTimeoutMs,
        parentSignal: signal,
      })
      totalUsage.inputTokens += response.usage.inputTokens
      totalUsage.outputTokens += response.usage.outputTokens
      if (response.modelId) lastModelId = response.modelId

      const guard = guardLightweightLlmResponse(response)
      if (!guard.ok) {
        return {
          ok: false,
          reason: guard.reason_code,
          modelId: response.modelId,
          usage: response.usage,
          finish: response.finish,
          sawToolCall: response.sawToolCall,
          text: response.text,
        }
      }
      return {
        ok: true,
        text: response.text,
        modelId: response.modelId,
        usage: response.usage,
        finish: response.finish,
        sawToolCall: response.sawToolCall,
      }
    }

    try {
      const value = await work({
        call,
        route,
        routeModelId,
        getModelId: () => lastModelId,
        getUsage: () => ({ ...totalUsage }),
      })
      return { ok: true, value, model: lastModelId, usage: { ...totalUsage } }
    } catch (error) {
      const failure = classifyLlmFailure(error)
      return {
        ok: false,
        phase: 'runtime',
        status: failure.status,
        reason: failure.reason,
        model: lastModelId,
        usage: { ...totalUsage },
      }
    } finally {
      semaphore.release()
    }
  }

  return {
    runWithSlot,
    getActiveCallCount: () => semaphore.activeCount(),
    limits: Object.freeze({
      maxInputBytes,
      maxOutputTokens,
      timeoutMs: defaultTimeoutMs,
      maxConcurrent,
    }),
  }
}

// --- Core client factory ---

export function createDualDriverDecisionClient(ctx, config = {}) {
  const maxInputBytes = toPositiveInt(config.maxInputBytes, DEFAULT_MAX_INPUT_BYTES, 128 * 1024)
  const maxOutputTokens = toPositiveInt(config.maxOutputTokens, DEFAULT_MAX_OUTPUT_TOKENS, 2048)
  const timeoutMs = toPositiveInt(config.timeoutMs, DEFAULT_TIMEOUT_MS, 120_000)
  const defaultCallTimeoutMs = toPositiveInt(config.callTimeoutMs, timeoutMs, 120_000)
  const discoveryTimeoutMs = toPositiveInt(config.discoveryTimeoutMs, DEFAULT_DISCOVERY_TIMEOUT_MS, 60_000)
  const discoveryCacheTtlMs = toPositiveInt(config.discoveryCacheTtlMs, DEFAULT_DISCOVERY_CACHE_TTL_MS, 300_000)
  const maxResponseBytes = toPositiveInt(config.maxResponseBytes, DEFAULT_MAX_RESPONSE_BYTES, 16 * 1024 * 1024)
  const maxConcurrent = toPositiveInt(config.maxConcurrent, DEFAULT_MAX_CONCURRENT, 32)
  const concurrencyPolicy = config.concurrencyPolicy === 'queue' ? 'queue' : 'reject'
  const fetchFn = typeof config.fetch === 'function' ? config.fetch : globalThis.fetch

  const discoveryCache = new Map()
  const semaphore = createConcurrencySemaphore(maxConcurrent)

  function isLlmFallbackAvailable() {
    const llm = safeService(ctx, 'llm')
    return Boolean(llm && (typeof llm.prepareCall === 'function' || typeof llm.stream === 'function'))
  }

  async function resolveMagpieProfile() {
    const profile = await resolveMagpieProfileInternal(ctx, config)
    if (!profile) return null
    return {
      baseURL: profile.baseURL,
      origin: profile.origin,
      hostname: profile.hostname,
      modelsUrl: profile.modelsUrl,
      decisionsUrl: profile.decisionsUrl,
      apiKeyEnv: profile.apiKeyEnv,
    }
  }

  async function discoverMagpieModels(profile, { refresh = false, customTimeoutMs = discoveryTimeoutMs, signal } = {}) {
    const cacheKey = `${profile.modelsUrl}|${profile.apiKeyEnv}`
    const now = Date.now()

    if (!refresh) {
      const cached = discoveryCache.get(cacheKey)
      if (cached && now < cached.expiresAt) {
        return {
          magpieConnected: true,
          decisionModels: cached.decisionModels.map(m => ({ ...m, endpoints: [...m.endpoints] })),
          discoveryError: undefined,
        }
      }
    }

    const apiKey = await resolveMagpieApiKey(ctx, profile)
    const headers = buildMagpieAuthHeaders(profile, apiKey, {
      accept: 'application/json',
      [MAGPIE_DECIDERS_HEADER]: '1',
    })

    try {
      const payload = await fetchBoundedJson({
        fetchFn,
        url: profile.modelsUrl,
        method: 'GET',
        headers,
        timeoutMs: customTimeoutMs,
        maxResponseBytes,
        parentSignal: signal,
      })
      const decisionModels = filterMagpieDecisionModels(payload)
      discoveryCache.set(cacheKey, {
        expiresAt: Date.now() + discoveryCacheTtlMs,
        decisionModels: decisionModels.map(m => ({ ...m, endpoints: [...m.endpoints] })),
      })
      return {
        magpieConnected: true,
        decisionModels,
        discoveryError: undefined,
      }
    } catch (error) {
      if (refresh) discoveryCache.delete(cacheKey)
      const classified = classifyHttpError(error)
      return {
        magpieConnected: false,
        decisionModels: [],
        discoveryError: classified.reason,
      }
    }
  }

  async function getModels({ refresh = false, timeoutMs: reqTimeoutMs, signal } = {}) {
    const llmFallbackAvailable = isLlmFallbackAvailable()
    const profile = await resolveMagpieProfileInternal(ctx, config)
    if (!profile) {
      return {
        ok: true,
        magpieConnected: false,
        magpieOrigin: null,
        decisionModels: [],
        llmFallbackAvailable,
      }
    }

    const effectiveTimeout = toPositiveInt(reqTimeoutMs, discoveryTimeoutMs, 60_000)
    const discovered = await discoverMagpieModels(profile, { refresh, customTimeoutMs: effectiveTimeout, signal })
    return {
      ok: true,
      magpieConnected: discovered.magpieConnected,
      magpieOrigin: profile.origin,
      decisionModels: discovered.decisionModels,
      llmFallbackAvailable,
      ...(discovered.discoveryError ? { discoveryError: discovered.discoveryError } : {}),
    }
  }

  async function tryMagpieDecisions({ profile, request, explicitModel, reqMaxInputBytes, callTimeoutMs, discTimeoutMs, signal, attempts }) {
    let targetModel = explicitModel
    if (!targetModel) {
      const discovered = await discoverMagpieModels(profile, {
        refresh: false,
        customTimeoutMs: discTimeoutMs,
        signal,
      })
      if (!discovered.magpieConnected) {
        const reason = sanitizeReasonCode(discovered.discoveryError, 'magpie_discovery_failed')
        attempts.push({ driver: 'decisions', model: null, ok: false, reason_code: reason, durationMs: 0 })
        return {
          ok: false,
          auditStatus: 'error',
          reason_code: reason,
          model: null,
          usage: { inputTokens: 0, outputTokens: 0 },
        }
      }
      if (discovered.decisionModels.length === 0) {
        attempts.push({ driver: 'decisions', model: null, ok: false, reason_code: 'no_decision_model', durationMs: 0 })
        return {
          ok: false,
          auditStatus: 'fallback',
          reason_code: 'no_decision_model',
          model: null,
          usage: { inputTokens: 0, outputTokens: 0 },
        }
      }
      targetModel = discovered.decisionModels[0].id
    }

    const cleanModel = sanitizeModelId(targetModel)
    const reqBody = buildDriverRequestBody(request.decisions, targetModel, reqMaxInputBytes)
    if (!reqBody) {
      attempts.push({ driver: 'decisions', model: cleanModel, ok: false, reason_code: 'invalid_request', durationMs: 0 })
      return {
        ok: false,
        auditStatus: 'fallback',
        reason_code: 'invalid_request',
        model: cleanModel,
        usage: { inputTokens: 0, outputTokens: 0 },
      }
    }

    const apiKey = await resolveMagpieApiKey(ctx, profile)
    const headers = buildMagpieAuthHeaders(profile, apiKey, {
      'content-type': 'application/json',
      accept: 'application/json',
    })

    const attemptStart = Date.now()
    try {
      const json = await fetchBoundedJson({
        fetchFn,
        url: profile.decisionsUrl,
        method: 'POST',
        headers,
        body: reqBody,
        timeoutMs: callTimeoutMs,
        maxResponseBytes,
        parentSignal: signal,
      })
      const defaultUsage = extractResponseUsage(json)
      const validator = request.decisions?.validate ?? request.validate
      const validated = invokeSafeValidator(validator, json, { driver: 'decisions', model: cleanModel }, defaultUsage)
      const attemptDuration = Date.now() - attemptStart
      if (!validated.ok) {
        attempts.push({
          driver: 'decisions',
          model: cleanModel,
          ok: false,
          reason_code: validated.reason_code,
          durationMs: attemptDuration,
        })
        return {
          ok: false,
          auditStatus: 'fallback',
          reason_code: validated.reason_code,
          model: cleanModel,
          usage: validated.usage,
        }
      }
      attempts.push({
        driver: 'decisions',
        model: cleanModel,
        ok: true,
        reason_code: 'ok',
        durationMs: attemptDuration,
      })
      return {
        ok: true,
        value: validated.value,
        ...(validated.meta ? { meta: validated.meta } : {}),
        model: cleanModel,
        usage: validated.usage,
      }
    } catch (error) {
      const classified = classifyHttpError(error)
      attempts.push({
        driver: 'decisions',
        model: cleanModel,
        ok: false,
        reason_code: classified.reason,
        durationMs: Date.now() - attemptStart,
      })
      return {
        ok: false,
        auditStatus: classified.status,
        reason_code: classified.reason,
        model: cleanModel,
        usage: { inputTokens: 0, outputTokens: 0 },
      }
    }
  }

  async function tryCustomSystemOne({ systemOneUrl, request, explicitModel, reqMaxInputBytes, callTimeoutMs, signal, attempts }) {
    const targetModel = explicitModel || DEFAULT_SYSTEMONE_MODEL
    const cleanModel = sanitizeModelId(targetModel) || DEFAULT_SYSTEMONE_MODEL
    const reqBody = buildDriverRequestBody(request.systemone, targetModel, reqMaxInputBytes)
    if (!reqBody) {
      attempts.push({ driver: 'systemone', model: cleanModel, ok: false, reason_code: 'invalid_request', durationMs: 0 })
      return {
        ok: false,
        auditStatus: 'fallback',
        reason_code: 'invalid_request',
        model: cleanModel,
        usage: { inputTokens: 0, outputTokens: 0 },
      }
    }

    const attemptStart = Date.now()
    try {
      // Strictly no Authorization header or host credentials sent to custom endpoints.
      const json = await fetchBoundedJson({
        fetchFn,
        url: systemOneUrl,
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: reqBody,
        timeoutMs: callTimeoutMs,
        maxResponseBytes,
        parentSignal: signal,
      })
      const defaultUsage = extractResponseUsage(json)
      const validator = request.systemone?.validate ?? request.validate
      const validated = invokeSafeValidator(validator, json, { driver: 'systemone', model: cleanModel }, defaultUsage)
      const attemptDuration = Date.now() - attemptStart
      if (!validated.ok) {
        attempts.push({
          driver: 'systemone',
          model: cleanModel,
          ok: false,
          reason_code: validated.reason_code,
          durationMs: attemptDuration,
        })
        return {
          ok: false,
          auditStatus: 'fallback',
          reason_code: validated.reason_code,
          model: cleanModel,
          usage: validated.usage,
        }
      }
      attempts.push({
        driver: 'systemone',
        model: cleanModel,
        ok: true,
        reason_code: 'ok',
        durationMs: attemptDuration,
      })
      return {
        ok: true,
        value: validated.value,
        ...(validated.meta ? { meta: validated.meta } : {}),
        model: cleanModel,
        usage: validated.usage,
      }
    } catch (error) {
      const classified = classifyHttpError(error)
      attempts.push({
        driver: 'systemone',
        model: cleanModel,
        ok: false,
        reason_code: classified.reason,
        durationMs: Date.now() - attemptStart,
      })
      return {
        ok: false,
        auditStatus: classified.status,
        reason_code: classified.reason,
        model: cleanModel,
        usage: { inputTokens: 0, outputTokens: 0 },
      }
    }
  }

  async function tryFallbackLlm({ request, overrideRoute, priorUsage, reqMaxInputBytes, reqMaxOutputTokens, callTimeoutMs, signal, attempts }) {
    const llm = safeService(ctx, 'llm')
    if (!llm || (typeof llm.prepareCall !== 'function' && typeof llm.stream !== 'function')) {
      attempts.push({ driver: 'llm', model: null, ok: false, reason_code: 'llm_unavailable', durationMs: 0 })
      return {
        ok: false,
        auditStatus: 'fallback',
        reason_code: 'llm_unavailable',
        model: null,
        usage: priorUsage,
      }
    }

    const route = overrideRoute ?? await resolveDefaultRoute(ctx, llm, config)
    if (!route) {
      attempts.push({ driver: 'llm', model: null, ok: false, reason_code: 'no_model_available', durationMs: 0 })
      return {
        ok: false,
        auditStatus: 'fallback',
        reason_code: 'no_model_available',
        model: null,
        usage: priorUsage,
      }
    }

    const routeModelId = sanitizeModelId(`${route.provider}/${route.model}`)
    const promptPayload = buildLlmPromptPayload(request.llm, route, reqMaxInputBytes)
    if (!promptPayload) {
      attempts.push({ driver: 'llm', model: routeModelId, ok: false, reason_code: 'invalid_request', durationMs: 0 })
      return {
        ok: false,
        auditStatus: 'fallback',
        reason_code: 'invalid_request',
        model: routeModelId,
        usage: priorUsage,
      }
    }

    const attemptStart = Date.now()
    try {
      const llmRes = await executeLightweightLlmCall({
        llm,
        route,
        system: promptPayload.system,
        userPrompt: promptPayload.userPrompt,
        maxInputBytes: reqMaxInputBytes,
        maxOutputTokens: reqMaxOutputTokens,
        timeoutMs: callTimeoutMs,
        parentSignal: signal,
      })
      const cleanModel = sanitizeModelId(llmRes.modelId) ?? routeModelId
      const combinedUsage = {
        inputTokens: priorUsage.inputTokens + llmRes.usage.inputTokens,
        outputTokens: priorUsage.outputTokens + llmRes.usage.outputTokens,
      }
      const attemptDuration = Date.now() - attemptStart

      const guard = guardLightweightLlmResponse(llmRes)
      if (!guard.ok) {
        attempts.push({ driver: 'llm', model: cleanModel, ok: false, reason_code: guard.reason_code, durationMs: attemptDuration })
        return {
          ok: false,
          auditStatus: 'fallback',
          reason_code: guard.reason_code,
          model: cleanModel,
          usage: combinedUsage,
        }
      }

      let validated
      if (typeof request.llm?.parseText === 'function') {
        validated = invokeSafeValidator(
          request.llm.parseText,
          llmRes.text,
          { driver: 'llm', model: cleanModel },
          combinedUsage,
        )
      } else {
        if (typeof llmRes.text !== 'string' || llmRes.text.trim() === '') {
          validated = { ok: false, reason_code: 'empty_output', usage: combinedUsage }
        } else {
          const parsedJson = parseStrictJsonObject(llmRes.text)
          if (!parsedJson) {
            validated = { ok: false, reason_code: 'invalid_json', usage: combinedUsage }
          } else {
            const validator = request.llm?.validate ?? request.validate
            validated = invokeSafeValidator(
              validator,
              parsedJson,
              { driver: 'llm', model: cleanModel, rawText: llmRes.text },
              combinedUsage,
            )
          }
        }
      }

      if (!validated.ok) {
        attempts.push({ driver: 'llm', model: cleanModel, ok: false, reason_code: validated.reason_code, durationMs: attemptDuration })
        return {
          ok: false,
          auditStatus: 'fallback',
          reason_code: validated.reason_code,
          model: cleanModel,
          usage: combinedUsage,
        }
      }

      attempts.push({ driver: 'llm', model: cleanModel, ok: true, reason_code: 'ok', durationMs: attemptDuration })
      return {
        ok: true,
        value: validated.value,
        ...(validated.meta ? { meta: validated.meta } : {}),
        model: cleanModel,
        usage: combinedUsage,
      }
    } catch (error) {
      const failure = classifyLlmFailure(error)
      attempts.push({ driver: 'llm', model: routeModelId, ok: false, reason_code: failure.reason, durationMs: Date.now() - attemptStart })
      return {
        ok: false,
        auditStatus: failure.status,
        reason_code: failure.reason,
        model: routeModelId,
        usage: priorUsage,
      }
    }
  }

  async function decideInternal(request = {}, internalOpts = {}) {
    const startedAt = Date.now()
    const attempts = []
    const zeroUsage = { inputTokens: 0, outputTokens: 0 }

    const makeFail = ({ failedDriver = null, model = null, usage = zeroUsage, reason_code, auditStatus = 'fallback' }) => ({
      ok: false,
      driver: 'fallback',
      failedDriver,
      model: sanitizeModelId(model),
      value: null,
      usage,
      durationMs: Date.now() - startedAt,
      reason_code: sanitizeReasonCode(reason_code, 'unknown'),
      auditStatus,
      attempts,
    })

    const validatedParams = validateDecisionControlParams(request)
    if (!validatedParams.ok) {
      return makeFail({
        failedDriver: validatedParams.failedDriver,
        reason_code: validatedParams.reason_code,
      })
    }
    const {
      strategy,
      fallbackModelOverride: overrideRoute,
      decisionModel: explicitModel,
      customEndpoint: systemOneUrl,
    } = validatedParams

    const reqMaxInputBytes = toPositiveInt(request.maxInputBytes, maxInputBytes, 128 * 1024)
    const reqMaxOutputTokens = toPositiveInt(request.maxOutputTokens, maxOutputTokens, 2048)
    const baseTotalTimeoutMs = resolveBudgetTimeoutMs(request.totalTimeoutMs ?? request.timeoutMs, timeoutMs, 120_000)
    const reqCallTimeoutMs = toPositiveInt(request.callTimeoutMs ?? request.timeoutMs, defaultCallTimeoutMs, 120_000)
    const reqDiscoveryTimeoutMs = toPositiveInt(request.discoveryTimeoutMs, discoveryTimeoutMs, 60_000)

    let effectiveTotalTimeoutMs = baseTotalTimeoutMs
    if (typeof request.deadlineMs === 'number' && Number.isFinite(request.deadlineMs)) {
      const remainingToDeadline = Math.max(0, Math.floor(request.deadlineMs - Date.now()))
      effectiveTotalTimeoutMs = Math.min(effectiveTotalTimeoutMs, remainingToDeadline)
    }

    const budget = createDecisionBudget(effectiveTotalTimeoutMs, request.signal ?? null)

    const budgetExhaustedFailure = (failedDriver = null, model = null, usage = zeroUsage) => {
      const reason = budget.isAborted() ? 'aborted' : 'timeout'
      return makeFail({ failedDriver, model, usage, reason_code: reason, auditStatus: 'error' })
    }

    if (budget.signal.aborted || budget.remainingMs() <= 0) {
      const earlyFail = budgetExhaustedFailure(null, null, zeroUsage)
      budget.dispose()
      return earlyFail
    }

    const shouldQueue = internalOpts.queueSlot === true || concurrencyPolicy === 'queue'
    if (shouldQueue) {
      try {
        await semaphore.acquire(budget.signal)
      } catch (err) {
        const reason = isTimeoutError(err) || budget.isTimedOut() ? 'timeout' : 'aborted'
        budget.dispose()
        return makeFail({ reason_code: reason, auditStatus: 'error' })
      }
    } else if (!semaphore.tryAcquire()) {
      budget.dispose()
      return makeFail({ reason_code: 'concurrency_limit', auditStatus: 'fallback' })
    }

    const computeStepTimeout = (stepMaxMs) => {
      const remaining = budget.remainingMs()
      if (remaining <= 0) return null
      return stepMaxMs < remaining ? Math.max(1, Math.floor(stepMaxMs)) : null
    }

    try {
      if (budget.signal.aborted || budget.remainingMs() <= 0) {
        return budgetExhaustedFailure(null, null, zeroUsage)
      }

      // Branch 1: Explicit custom System One endpoint (no LLM fallback).
      if (strategy === 'custom_systemone') {
        const result = await tryCustomSystemOne({
          systemOneUrl,
          request,
          explicitModel,
          reqMaxInputBytes,
          callTimeoutMs: computeStepTimeout(reqCallTimeoutMs),
          signal: budget.signal,
          attempts,
        })
        if (result.ok) {
          return {
            ok: true,
            driver: 'systemone',
            model: result.model,
            value: result.value,
            ...(result.meta ? { meta: result.meta } : {}),
            usage: result.usage,
            durationMs: Date.now() - startedAt,
            reason_code: 'ok',
            attempts,
          }
        }
        return makeFail({
          failedDriver: 'systemone',
          model: result.model,
          usage: result.usage,
          reason_code: result.reason_code,
          auditStatus: result.auditStatus,
        })
      }

      // Branch 2: Magpie primary (`magpie_only` or `auto`).
      const profile = await resolveMagpieProfileInternal(ctx, config)
      if (budget.signal.aborted || budget.remainingMs() <= 0) {
        return budgetExhaustedFailure('decisions', null, zeroUsage)
      }

      let priorUsage = { inputTokens: 0, outputTokens: 0 }
      let magpieFailure = null
      let magpieBoundedByBudget = false

      if (profile) {
        const magpieCallTimeoutMs = computeStepTimeout(reqCallTimeoutMs)
        const magpieDiscTimeoutMs = computeStepTimeout(Math.min(reqDiscoveryTimeoutMs, reqCallTimeoutMs))
        magpieBoundedByBudget = magpieCallTimeoutMs === null
        const magpieRes = await tryMagpieDecisions({
          profile,
          request,
          explicitModel,
          reqMaxInputBytes,
          callTimeoutMs: magpieCallTimeoutMs,
          discTimeoutMs: magpieDiscTimeoutMs,
          signal: budget.signal,
          attempts,
        })
        if (magpieRes.ok) {
          return {
            ok: true,
            driver: 'decisions',
            model: magpieRes.model,
            value: magpieRes.value,
            ...(magpieRes.meta ? { meta: magpieRes.meta } : {}),
            usage: magpieRes.usage,
            durationMs: Date.now() - startedAt,
            reason_code: 'ok',
            attempts,
          }
        }
        priorUsage = magpieRes.usage
        magpieFailure = magpieRes
      } else {
        magpieFailure = {
          auditStatus: 'fallback',
          reason_code: 'magpie_not_configured',
          model: null,
          usage: priorUsage,
        }
      }

      if (strategy === 'magpie_only') {
        return makeFail({
          failedDriver: 'decisions',
          model: magpieFailure.model,
          usage: priorUsage,
          reason_code: magpieFailure.reason_code,
          auditStatus: magpieFailure.auditStatus,
        })
      }

      // Respect end-to-end timeout / external abort before launching fallback driver.
      if (
        budget.signal.aborted
        || budget.remainingMs() <= 0
        || (magpieBoundedByBudget && magpieFailure?.reason_code === 'timeout' && !budget.isAborted())
      ) {
        return budgetExhaustedFailure('decisions', magpieFailure?.model ?? null, priorUsage)
      }

      // Branch 3 (`strategy === 'auto'`): Automatic fallback to lightweight `ctx.llm`.
      const llmRes = await tryFallbackLlm({
        request,
        overrideRoute,
        priorUsage,
        reqMaxInputBytes,
        reqMaxOutputTokens,
        callTimeoutMs: computeStepTimeout(reqCallTimeoutMs),
        signal: budget.signal,
        attempts,
      })
      if (llmRes.ok) {
        return {
          ok: true,
          driver: 'llm',
          model: llmRes.model,
          value: llmRes.value,
          ...(llmRes.meta ? { meta: llmRes.meta } : {}),
          usage: llmRes.usage,
          durationMs: Date.now() - startedAt,
          reason_code: 'ok',
          attempts,
        }
      }

      const finalAuditStatus = llmRes.auditStatus === 'error'
        ? 'error'
        : (llmRes.reason_code === 'llm_unavailable' && magpieFailure?.auditStatus === 'error'
          ? 'error'
          : llmRes.auditStatus)
      const finalReason = (llmRes.reason_code === 'llm_unavailable' && profile && magpieFailure?.reason_code)
        ? magpieFailure.reason_code
        : llmRes.reason_code
      const failedDriver = (llmRes.reason_code === 'llm_unavailable' && profile)
        ? 'decisions'
        : 'llm'

      return makeFail({
        failedDriver,
        model: llmRes.model ?? magpieFailure?.model ?? null,
        usage: llmRes.usage,
        reason_code: finalReason,
        auditStatus: finalAuditStatus,
      })
    } finally {
      semaphore.release()
      budget.dispose()
    }
  }

  async function decide(request = {}) {
    try {
      return await decideInternal(request, { queueSlot: false })
    } catch {
      return {
        ok: false,
        driver: 'fallback',
        failedDriver: null,
        model: null,
        value: null,
        usage: { inputTokens: 0, outputTokens: 0 },
        durationMs: 0,
        reason_code: 'internal_error',
        auditStatus: 'error',
        attempts: [],
      }
    }
  }

  /**
   * Execute a batch of decision requests in parallel with bounded concurrency and a shared
   * end-to-end timeout budget (designed for multi-batch Stage-1 dynamic skill screening).
   * Preserves input order, pre-warms Magpie discovery once, and never throws unhandled errors.
   */
  async function decideBatch(requests, options = {}) {
    const startedAt = Date.now()
    if (!Array.isArray(requests) || requests.length === 0) {
      return {
        ok: true,
        allOk: true,
        succeededCount: 0,
        failedCount: 0,
        timedOut: false,
        aborted: false,
        durationMs: Date.now() - startedAt,
        usage: { inputTokens: 0, outputTokens: 0 },
        results: [],
      }
    }

    const baseTotalTimeoutMs = resolveBudgetTimeoutMs(options.totalTimeoutMs ?? options.timeoutMs, timeoutMs, 120_000)
    const batchCallTimeoutMs = toPositiveInt(
      options.callTimeoutMs ?? options.timeoutMs,
      Math.max(1, Math.min(defaultCallTimeoutMs, baseTotalTimeoutMs || defaultCallTimeoutMs)),
      120_000,
    )
    let effectiveTotalTimeoutMs = baseTotalTimeoutMs
    if (typeof options.deadlineMs === 'number' && Number.isFinite(options.deadlineMs)) {
      const remainingToDeadline = Math.max(0, Math.floor(options.deadlineMs - Date.now()))
      effectiveTotalTimeoutMs = Math.min(effectiveTotalTimeoutMs, remainingToDeadline)
    }

    const requestedConcurrency = toPositiveInt(options.concurrency, maxConcurrent, 32)
    const workerCount = Math.min(requests.length, requestedConcurrency, maxConcurrent)
    const warmDiscovery = options.warmDiscovery !== false
    const budget = createDecisionBudget(effectiveTotalTimeoutMs, options.signal ?? null)
    const results = new Array(requests.length)

    const makeBudgetSkippedResult = () => ({
      ok: false,
      driver: 'fallback',
      failedDriver: null,
      model: null,
      value: null,
      usage: { inputTokens: 0, outputTokens: 0 },
      durationMs: 0,
      reason_code: budget.isAborted() ? 'aborted' : 'timeout',
      auditStatus: 'error',
      attempts: [],
    })

    try {
      // Single discovery pre-warm before parallel workers launch so N batches issue <= 1 GET /v1/models.
      if (warmDiscovery && !budget.signal.aborted && budget.remainingMs() > 0) {
        const needsDiscovery = requests.some(req => (
          isPlainObject(req)
          && req.strategy !== 'custom_systemone'
          && !sanitizeModelId(req.decisionModel)
        ))
        if (needsDiscovery) {
          const profile = await resolveMagpieProfileInternal(ctx, config)
          if (profile && !budget.signal.aborted && budget.remainingMs() > 0) {
            const prewarmRem = budget.remainingMs()
            await discoverMagpieModels(profile, {
              refresh: false,
              customTimeoutMs: discoveryTimeoutMs < prewarmRem ? discoveryTimeoutMs : null,
              signal: budget.signal,
            })
          }
        }
      }

      let cursor = 0
      const runWorker = async () => {
        for (;;) {
          const index = cursor
          if (index >= requests.length) break
          cursor += 1

          if (budget.signal.aborted || budget.remainingMs() <= 0) {
            results[index] = makeBudgetSkippedResult()
            continue
          }

          const item = requests[index]
          if (!isPlainObject(item)) {
            results[index] = {
              ok: false,
              driver: 'fallback',
              failedDriver: null,
              model: null,
              value: null,
              usage: { inputTokens: 0, outputTokens: 0 },
              durationMs: 0,
              reason_code: 'invalid_request',
              auditStatus: 'fallback',
              attempts: [],
            }
            continue
          }

          const itemTotalMs = item.totalTimeoutMs !== undefined
            ? resolveBudgetTimeoutMs(item.totalTimeoutMs, effectiveTotalTimeoutMs, 120_000)
            : effectiveTotalTimeoutMs
          const itemCallMs = item.callTimeoutMs !== undefined
            ? toPositiveInt(item.callTimeoutMs, batchCallTimeoutMs, 120_000)
            : batchCallTimeoutMs
          const itemSignal = (item.signal && typeof AbortSignal.any === 'function')
            ? AbortSignal.any([budget.signal, item.signal])
            : budget.signal

          try {
            results[index] = await decideInternal(
              {
                ...item,
                callTimeoutMs: itemCallMs,
                totalTimeoutMs: itemTotalMs,
                signal: itemSignal,
              },
              { queueSlot: true },
            )
          } catch {
            results[index] = {
              ok: false,
              driver: 'fallback',
              failedDriver: null,
              model: null,
              value: null,
              usage: { inputTokens: 0, outputTokens: 0 },
              durationMs: 0,
              reason_code: 'internal_error',
              auditStatus: 'error',
              attempts: [],
            }
          }
        }
      }

      await Promise.all(Array.from({ length: workerCount }, () => runWorker()))

      let succeededCount = 0
      let failedCount = 0
      let totalInputTokens = 0
      let totalOutputTokens = 0
      for (let i = 0; i < results.length; i += 1) {
        const res = results[i] ?? makeBudgetSkippedResult()
        results[i] = res
        if (res.ok) succeededCount += 1
        else failedCount += 1
        totalInputTokens += toNonNegativeInt(res.usage?.inputTokens)
        totalOutputTokens += toNonNegativeInt(res.usage?.outputTokens)
      }

      return {
        ok: succeededCount > 0,
        allOk: failedCount === 0,
        succeededCount,
        failedCount,
        timedOut: budget.isTimedOut(),
        aborted: budget.isAborted(),
        durationMs: Date.now() - startedAt,
        usage: { inputTokens: totalInputTokens, outputTokens: totalOutputTokens },
        results,
      }
    } catch {
      const filled = requests.map((_, idx) => results[idx] ?? {
        ok: false,
        driver: 'fallback',
        failedDriver: null,
        model: null,
        value: null,
        usage: { inputTokens: 0, outputTokens: 0 },
        durationMs: 0,
        reason_code: 'internal_error',
        auditStatus: 'error',
        attempts: [],
      })
      const succeededCount = filled.filter(r => r.ok).length
      return {
        ok: succeededCount > 0,
        allOk: false,
        succeededCount,
        failedCount: filled.length - succeededCount,
        timedOut: budget.isTimedOut(),
        aborted: budget.isAborted(),
        durationMs: Date.now() - startedAt,
        usage: { inputTokens: 0, outputTokens: 0 },
        results: filled,
      }
    } finally {
      budget.dispose()
    }
  }

  return {
    getModels,
    decide,
    decideBatch,
    resolveMagpieProfile,
    isLlmFallbackAvailable,
    clearDiscoveryCache: () => discoveryCache.clear(),
    getActiveCallCount: () => semaphore.activeCount(),
    limits: Object.freeze({
      maxInputBytes,
      maxOutputTokens,
      timeoutMs,
      callTimeoutMs: defaultCallTimeoutMs,
      discoveryTimeoutMs,
      discoveryCacheTtlMs,
      maxResponseBytes,
      maxConcurrent,
      concurrencyPolicy,
    }),
  }
}
