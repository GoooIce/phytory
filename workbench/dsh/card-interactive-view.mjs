/**
 * Host dual-driver decision service & HTTP routes for ADR-0015 Card Interactive View
 * (`卡面交互视图`, Ticket #135, Part of #133).
 *
 * Mounts three authenticated / origin-fenced endpoints:
 *   - GET  /api/workbench/card-view/models
 *   - POST /api/workbench/card-view/decide
 *   - GET  /api/workbench/card-view/audit
 *
 * Strict invariants:
 *   - Deterministic AST slicing first (`sliceMarkdownForCardView`): short plain text or
 *     zero-candidate prose returns `kept_compact` with zero model calls.
 *   - Dual-driver routing with concurrency semaphore (`maxConcurrent = 2`):
 *       1. Primary: Magpie native `POST /v1/decisions` (or custom `POST /v1/systemone`),
 *          reusing host `llm-pi-ai` `providers.magpie` config & write-only `ctx.credentials`
 *          resolution (never serializes, logs, audits, or returns API keys).
 *       2. Fallback (`strategy === 'auto'` only): `ctx.llm.prepareCall` with zero tools,
 *          lowest `reasoningEffort`, `maxTokens: 256`, and strict timeout.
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
  HostRouteError,
  failHostRoute as fail,
  fence,
  normalizeMountPrefix,
  safeService,
  sendJson as send,
  trustedHostSet,
} from './host-utils.mjs'

export const CARD_VIEW_BASE_PATH = '/api/workbench/card-view'
export const CARD_VIEW_MODELS_PATH = '/api/workbench/card-view/models'
export const CARD_VIEW_DECIDE_PATH = '/api/workbench/card-view/decide'
export const CARD_VIEW_AUDIT_PATH = '/api/workbench/card-view/audit'
export const MAGPIE_DECIDERS_HEADER = 'X-Magpie-Deciders'

export const DEFAULT_MAX_INPUT_BYTES = CARD_VIEW_DEFAULT_MAX_INPUT_BYTES
export const DEFAULT_MAX_OUTPUT_TOKENS = 256
export const DEFAULT_TIMEOUT_MS = 15_000
export const DEFAULT_DISCOVERY_TIMEOUT_MS = 8_000
export const DEFAULT_DISCOVERY_CACHE_TTL_MS = 45_000
export const DEFAULT_MAX_RESPONSE_BYTES = 2 * 1024 * 1024
export const DEFAULT_MAX_CONCURRENT = 2
export const DEFAULT_MAX_AUDIT_EVENTS = 200

const MAX_REQUEST_BODY_BYTES = 512 * 1024
const AUDIT_SCHEMA_VERSION = 1
const MAGPIE_SETTINGS_NS = 'llm-pi-ai'
const MAGPIE_PROVIDER_ID = 'magpie'
const DEFAULT_MAGPIE_KEY_REF = 'MAGPIE_API_KEY'
const LOCALHOST_MAGPIE_FALLBACK_KEY = 'magpie-phytory'
const DEFAULT_SYSTEMONE_MODEL = 'clef-flash'

const CREDENTIAL_REF_RE = /^[A-Za-z_][A-Za-z0-9_]*$/
const SAFE_MODEL_CHAR_RE = /[^A-Za-z0-9._:/-]/g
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

function cleanShortLabel(value, maxLen = 160) {
  if (typeof value !== 'string') return ''
  return value.replace(CONTROL_CHAR_GLOBAL_RE, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLen)
}

function truncateUtf8(text, maxBytes) {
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

/**
 * Normalize a Magpie baseURL to its `/v1/models` discovery URL.
 * Examples:
 *   http://127.0.0.1:3425/v1  -> http://127.0.0.1:3425/v1/models
 *   http://127.0.0.1:3425     -> http://127.0.0.1:3425/v1/models
 */
export function normalizeMagpieModelsUrl(rawBaseURL) {
  const parsed = parseSafeHttpUrl(rawBaseURL)
  if (!parsed) return null
  if (/\/v1\/models$/i.test(parsed.cleanPath)) {
    return parsed.base
  }
  if (/\/v1$/i.test(parsed.cleanPath)) {
    return `${parsed.base}/models`
  }
  return `${parsed.base}/v1/models`
}

/**
 * Normalize a Magpie baseURL to its `/v1/decisions` endpoint URL.
 * Examples:
 *   http://127.0.0.1:3425/v1  -> http://127.0.0.1:3425/v1/decisions
 *   http://127.0.0.1:3425     -> http://127.0.0.1:3425/v1/decisions
 */
export function normalizeMagpieDecisionsUrl(rawBaseURL) {
  const parsed = parseSafeHttpUrl(rawBaseURL)
  if (!parsed) return null
  if (/\/v1\/decisions$/i.test(parsed.cleanPath)) {
    return parsed.base
  }
  if (/\/v1$/i.test(parsed.cleanPath)) {
    return `${parsed.base}/decisions`
  }
  return `${parsed.base}/v1/decisions`
}

/**
 * Normalize a custom System One / Clef endpoint URL to `/v1/systemone`.
 * Rejects non-http(s) URLs and URLs carrying embedded username/password credentials.
 */
export function normalizeSystemOneUrl(rawEndpoint) {
  const parsed = parseSafeHttpUrl(rawEndpoint)
  if (!parsed) return null
  if (/\/v1\/systemone$/i.test(parsed.cleanPath)) {
    return parsed.base
  }
  if (/\/v1$/i.test(parsed.cleanPath)) {
    return `${parsed.base}/systemone`
  }
  return `${parsed.base}/v1/systemone`
}

// --- Magpie model filtering ---

/**
 * Filter Magpie `GET /v1/models` (with `X-Magpie-Deciders: 1`) response payload
 * to sanitized decision model descriptors only, omitting ordinary chat models.
 */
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

// --- Host-side Magpie config & write-only credential resolution ---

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

async function resolveMagpieProfile(ctx, config) {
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

/**
 * Resolve the Magpie API key strictly on the host via `ctx.credentials.resolve(apiKeyEnv)`.
 * Never serializes, logs, audits, or returns the secret to HTTP callers.
 */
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

// --- Redacted atomic local audit ledger ---

function sanitizeAuditModel(model) {
  if (typeof model !== 'string') return null
  const cleaned = model.trim().replace(SAFE_MODEL_CHAR_RE, '').slice(0, 120)
  return cleaned || null
}

function sanitizeAuditReason(reason) {
  if (typeof reason !== 'string') return 'unknown'
  const cleaned = reason.trim().toLowerCase().replace(SAFE_REASON_CHAR_RE, '_').replace(/_+/g, '_').slice(0, 64)
  return cleaned || 'unknown'
}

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
    model: sanitizeAuditModel(raw.model),
    durationMs: toNonNegativeInt(raw.durationMs),
    inputTokens: toNonNegativeInt(raw.inputTokens),
    outputTokens: toNonNegativeInt(raw.outputTokens),
    selectedWidgets: sanitizeAuditWidgets(raw.selectedWidgets),
    reason: sanitizeAuditReason(raw.reason),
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

// --- Bounded HTTP JSON client (referenced timeout timers for Node 22 CI) ---

function createTimeoutError(timeoutMs, code = 'CARD_VIEW_TIMEOUT') {
  const err = new Error(`card-interactive-view: request timed out after ${timeoutMs}ms`)
  err.code = code
  return err
}

function createAbortedError(code = 'CARD_VIEW_ABORTED') {
  const err = new Error('card-interactive-view: request aborted')
  err.code = code
  return err
}

async function readBoundedResponseText(response, maxBytes) {
  const declared = Number(response.headers?.get?.('content-length') ?? NaN)
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel?.().catch(() => {})
    const err = new Error('response exceeded byte limit')
    err.code = 'CARD_VIEW_RESPONSE_TOO_LARGE'
    throw err
  }
  if (!response.body || typeof response.body.getReader !== 'function') {
    const text = await response.text()
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      const err = new Error('response exceeded byte limit')
      err.code = 'CARD_VIEW_RESPONSE_TOO_LARGE'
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
        err.code = 'CARD_VIEW_RESPONSE_TOO_LARGE'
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
  if (code === 'CARD_VIEW_TIMEOUT' || code === 'TIMEOUT' || error?.name === 'TimeoutError') {
    return { status: 'error', reason: 'timeout' }
  }
  if (code === 'CARD_VIEW_ABORTED' || code === 'ABORTED' || error?.name === 'AbortError') {
    return { status: 'error', reason: 'aborted' }
  }
  if (code === 'CARD_VIEW_RESPONSE_TOO_LARGE') {
    return { status: 'error', reason: 'response_too_large' }
  }
  if (code === 'CARD_VIEW_INVALID_JSON') {
    return { status: 'fallback', reason: 'invalid_json' }
  }
  if (code === 'CARD_VIEW_HTTP_ERROR') {
    const httpStatus = Number.isInteger(error?.httpStatus) ? error.httpStatus : 0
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
  const controller = new AbortController()
  // Keep timer referenced for Node 22 CI; always cleared in finally.
  const timer = setTimeout(() => {
    controller.abort(createTimeoutError(timeoutMs))
  }, timeoutMs)

  const onParentAbort = () => {
    controller.abort(createAbortedError())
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
      err.code = 'CARD_VIEW_HTTP_ERROR'
      err.httpStatus = response.status
      throw err
    }
    const rawText = await readBoundedResponseText(response, maxResponseBytes)
    let parsed
    try {
      parsed = JSON.parse(rawText)
    } catch {
      const err = new Error('upstream returned invalid JSON')
      err.code = 'CARD_VIEW_INVALID_JSON'
      throw err
    }
    if (!parsed || typeof parsed !== 'object' || !assertSafeTree(parsed)) {
      const err = new Error('upstream JSON payload rejected')
      err.code = 'CARD_VIEW_INVALID_JSON'
      throw err
    }
    return parsed
  } catch (error) {
    if (controller.signal.aborted && controller.signal.reason instanceof Error) {
      throw controller.signal.reason
    }
    throw error
  } finally {
    clearTimeout(timer)
    if (parentSignal) {
      parentSignal.removeEventListener('abort', onParentAbort)
    }
  }
}

// --- Lightweight ctx.llm fallback driver (zero tools, lowest reasoningEffort) ---

function parseModelOverride(raw) {
  if (raw === undefined || raw === null) return { ok: true, route: null }
  if (!isPlainObject(raw)) {
    return { ok: false, error: 'fallbackModelOverride must be an object with provider and model' }
  }
  const keys = Object.keys(raw).filter(k => raw[k] !== undefined && raw[k] !== null && raw[k] !== '')
  if (keys.length === 0) return { ok: true, route: null }
  const provider = typeof raw.provider === 'string' ? raw.provider.trim() : ''
  const model = typeof raw.model === 'string' ? raw.model.trim() : ''
  if (!provider || !model || CONTROL_CHAR_RE.test(provider) || CONTROL_CHAR_RE.test(model) || provider.length > 80 || model.length > 160) {
    return { ok: false, error: 'fallbackModelOverride requires non-empty provider and model strings' }
  }
  return { ok: true, route: { provider, model } }
}

function selectLowestReasoningEffort(modelInfo) {
  const efforts = modelInfo?.reasoning?.efforts
  if (!Array.isArray(efforts) || efforts.length === 0) return undefined
  const first = efforts[0]
  if (typeof first === 'string' && first.trim()) return first.trim()
  if (first && typeof first === 'object' && typeof first.id === 'string' && first.id.trim()) {
    return first.id.trim()
  }
  return undefined
}

async function resolveDefaultLlmRoute(ctx, llm, config) {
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

  const sessionController = safeService(ctx, 'sessionController')
  if (sessionController && typeof sessionController.modelCatalog === 'function') {
    try {
      const catalog = await sessionController.modelCatalog()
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

function normalizeLlmUsage(raw) {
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

function raceWithSignal(promise, signal) {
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

async function consumeLlmStream(iterable, signal) {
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
          usage = normalizeLlmUsage(chunk.usage)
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
    err.code = finish.failure?.code || (finish.kind === 'aborted' ? 'CARD_VIEW_ABORTED' : 'CARD_VIEW_LLM_ERROR')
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

async function executeLightweightLlmCall({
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
  const controller = new AbortController()
  // Keep timer referenced for Node 22 CI; always cleared in finally.
  const timer = setTimeout(() => {
    controller.abort(createTimeoutError(timeoutMs))
  }, timeoutMs)

  const onParentAbort = () => {
    controller.abort(createAbortedError())
  }
  if (parentSignal) {
    if (parentSignal.aborted) onParentAbort()
    else parentSignal.addEventListener('abort', onParentAbort, { once: true })
  }

  try {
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
    noStreamErr.code = 'CARD_VIEW_LLM_UNAVAILABLE'
    throw noStreamErr
  } finally {
    clearTimeout(timer)
    if (parentSignal) {
      parentSignal.removeEventListener('abort', onParentAbort)
    }
  }
}

function classifyLlmFailure(error) {
  const code = typeof error?.code === 'string' ? error.code : ''
  if (code === 'CARD_VIEW_TIMEOUT' || code === 'TIMEOUT' || error?.name === 'TimeoutError') {
    return { status: 'error', reason: 'timeout' }
  }
  if (code === 'CARD_VIEW_ABORTED' || code === 'ABORTED' || error?.name === 'AbortError') {
    return { status: 'error', reason: 'llm_aborted' }
  }
  if (code === 'CARD_VIEW_LLM_UNAVAILABLE') {
    return { status: 'fallback', reason: 'llm_unavailable' }
  }
  return { status: 'error', reason: 'llm_error' }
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
  const fetchFn = typeof config.fetch === 'function' ? config.fetch : globalThis.fetch

  const ledger = createAuditLedgerStore({
    filePath: defaultAuditFilePath(config),
    maxEvents: maxAuditEvents,
  })

  // In-memory short-TTL cache for discovered Magpie decision models.
  // Keyed by `<modelsUrl>|<apiKeyEnv>` so settings changes invalidate automatically.
  const discoveryCache = new Map()
  let activeCalls = 0

  function isLlmFallbackAvailable() {
    const llm = safeService(ctx, 'llm')
    return Boolean(llm && (typeof llm.prepareCall === 'function' || typeof llm.stream === 'function'))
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

  async function getModels({ refresh = false } = {}, signal) {
    const llmFallbackAvailable = isLlmFallbackAvailable()
    const profile = await resolveMagpieProfile(ctx, config)
    if (!profile) {
      return {
        ok: true,
        magpieConnected: false,
        magpieOrigin: null,
        decisionModels: [],
        llmFallbackAvailable,
      }
    }

    const discovered = await discoverMagpieModels(profile, { refresh, signal })
    return {
      ok: true,
      magpieConnected: discovered.magpieConnected,
      magpieOrigin: profile.origin,
      decisionModels: discovered.decisionModels,
      llmFallbackAvailable,
      ...(discovered.discoveryError ? { discoveryError: discovered.discoveryError } : {}),
    }
  }

  function makeFailClosedResponse(sliced, reason, durationMs) {
    return {
      ok: true,
      status: 'fallback',
      mode: 'compact_text',
      driver: 'fallback',
      model: null,
      reason: sanitizeAuditReason(reason),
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

  async function tryMagpieDecisions({ profile, explicitModel, question, sliced, startedAt, signal }) {
    let targetModel = explicitModel
    if (!targetModel) {
      const remainingDiscovery = Math.max(100, Math.min(discoveryTimeoutMs, timeoutMs - (Date.now() - startedAt)))
      const discovered = await discoverMagpieModels(profile, {
        refresh: false,
        customTimeoutMs: remainingDiscovery,
        signal,
      })
      if (!discovered.magpieConnected) {
        return {
          ok: false,
          auditStatus: 'error',
          reason: discovered.discoveryError || 'magpie_discovery_failed',
          model: null,
          usage: { inputTokens: 0, outputTokens: 0 },
        }
      }
      if (discovered.decisionModels.length === 0) {
        return {
          ok: false,
          auditStatus: 'fallback',
          reason: 'no_decision_model',
          model: null,
          usage: { inputTokens: 0, outputTokens: 0 },
        }
      }
      targetModel = discovered.decisionModels[0].id
    }

    const apiKey = await resolveMagpieApiKey(ctx, profile)
    const headers = buildMagpieAuthHeaders(profile, apiKey, {
      'content-type': 'application/json',
      accept: 'application/json',
    })
    const reqBody = buildDecisionsApiRequest({
      model: targetModel,
      question,
      sliced,
      maxInputBytes,
    })

    const remainingTimeout = Math.max(100, timeoutMs - (Date.now() - startedAt))
    try {
      const json = await fetchBoundedJson({
        fetchFn,
        url: profile.decisionsUrl,
        method: 'POST',
        headers,
        body: reqBody,
        timeoutMs: remainingTimeout,
        maxResponseBytes,
        parentSignal: signal,
      })
      const parsed = parseDecisionsApiResponse(json, sliced, { upgradeThreshold })
      if (!parsed.ok) {
        return {
          ok: false,
          auditStatus: 'fallback',
          reason: parsed.reason || 'invalid_payload',
          model: targetModel,
          usage: parsed.usage,
        }
      }
      return {
        ok: true,
        decision: parsed.decision,
        upgradeProbability: parsed.upgradeProbability,
        model: targetModel,
        usage: parsed.usage,
      }
    } catch (error) {
      const classified = classifyHttpError(error)
      return {
        ok: false,
        auditStatus: classified.status,
        reason: classified.reason,
        model: targetModel,
        usage: { inputTokens: 0, outputTokens: 0 },
      }
    }
  }

  async function tryCustomSystemOne({ systemOneUrl, explicitModel, question, sliced, startedAt, signal }) {
    const targetModel = explicitModel || DEFAULT_SYSTEMONE_MODEL
    const reqBody = buildSystemOneRequest({
      model: targetModel,
      question,
      sliced,
      maxInputBytes,
    })
    const remainingTimeout = Math.max(100, timeoutMs - (Date.now() - startedAt))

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
        timeoutMs: remainingTimeout,
        maxResponseBytes,
        parentSignal: signal,
      })
      const parsed = parseSystemOneResponse(json, sliced, { upgradeThreshold })
      if (!parsed.ok) {
        return {
          ok: false,
          auditStatus: 'fallback',
          reason: parsed.reason || 'invalid_payload',
          model: targetModel,
          usage: parsed.usage,
        }
      }
      return {
        ok: true,
        decision: parsed.decision,
        upgradeProbability: parsed.upgradeProbability,
        model: targetModel,
        usage: parsed.usage,
      }
    } catch (error) {
      const classified = classifyHttpError(error)
      return {
        ok: false,
        auditStatus: classified.status,
        reason: classified.reason,
        model: targetModel,
        usage: { inputTokens: 0, outputTokens: 0 },
      }
    }
  }

  async function tryFallbackLlm({ question, sliced, overrideRoute, priorUsage, startedAt, signal }) {
    const llm = safeService(ctx, 'llm')
    if (!llm || (typeof llm.prepareCall !== 'function' && typeof llm.stream !== 'function')) {
      return {
        ok: false,
        auditStatus: 'fallback',
        reason: 'llm_unavailable',
        model: null,
        usage: priorUsage,
      }
    }

    const route = overrideRoute ?? await resolveDefaultLlmRoute(ctx, llm, config)
    if (!route) {
      return {
        ok: false,
        auditStatus: 'fallback',
        reason: 'no_model_available',
        model: null,
        usage: priorUsage,
      }
    }

    const routeModelId = `${route.provider}/${route.model}`
    const { system, userPrompt } = buildFallbackLlmDecisionPrompt({
      question,
      sliced,
      maxInputBytes,
    })
    const remainingTimeout = Math.max(100, timeoutMs - (Date.now() - startedAt))

    try {
      const llmRes = await executeLightweightLlmCall({
        llm,
        route,
        system,
        userPrompt,
        maxInputBytes,
        maxOutputTokens,
        timeoutMs: remainingTimeout,
        parentSignal: signal,
      })
      const combinedUsage = {
        inputTokens: priorUsage.inputTokens + llmRes.usage.inputTokens,
        outputTokens: priorUsage.outputTokens + llmRes.usage.outputTokens,
      }

      if (llmRes.sawToolCall || llmRes.finish.kind === 'tool-calls') {
        return {
          ok: false,
          auditStatus: 'fallback',
          reason: 'tool_calls_rejected',
          model: llmRes.modelId,
          usage: combinedUsage,
        }
      }

      if (llmRes.finish.kind === 'max-tokens') {
        return {
          ok: false,
          auditStatus: 'fallback',
          reason: 'max_tokens_truncated',
          model: llmRes.modelId,
          usage: combinedUsage,
        }
      }

      const parsed = parseFallbackLlmDecisionText(llmRes.text, sliced)
      if (!parsed.ok) {
        return {
          ok: false,
          auditStatus: 'fallback',
          reason: parsed.reason || 'invalid_json',
          model: llmRes.modelId,
          usage: combinedUsage,
        }
      }

      return {
        ok: true,
        decision: parsed.decision,
        model: llmRes.modelId,
        usage: combinedUsage,
      }
    } catch (error) {
      const failure = classifyLlmFailure(error)
      return {
        ok: false,
        auditStatus: failure.status,
        reason: failure.reason,
        model: routeModelId,
        usage: priorUsage,
      }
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

    // Step 2: Concurrency cap (`maxConcurrent = 2`).
    if (activeCalls >= maxConcurrent) {
      const durationMs = Date.now() - startedAt
      await ledger.record({
        status: 'fallback',
        driver: 'fallback',
        model: null,
        durationMs,
        inputTokens: 0,
        outputTokens: 0,
        selectedWidgets: [],
        reason: 'concurrency_limit',
      })
      return makeFailClosedResponse(sliced, 'concurrency_limit', durationMs)
    }

    activeCalls += 1
    try {
      // Branch 1: Explicit custom System One endpoint (no LLM fallback).
      if (strategy === 'custom_systemone') {
        const result = await tryCustomSystemOne({
          systemOneUrl,
          explicitModel: explicitDecisionModel,
          question,
          sliced,
          startedAt,
          signal,
        })
        if (result.ok) {
          return await recordAndBuildDecisionOutcome({
            decision: result.decision,
            driver: 'systemone',
            model: result.model,
            sliced,
            upgradeProbability: result.upgradeProbability,
            usage: result.usage,
            startedAt,
          })
        }
        const durationMs = Date.now() - startedAt
        await ledger.record({
          status: result.auditStatus,
          driver: 'fallback',
          model: result.model,
          durationMs,
          inputTokens: result.usage.inputTokens,
          outputTokens: result.usage.outputTokens,
          selectedWidgets: [],
          reason: result.reason,
        })
        return makeFailClosedResponse(sliced, result.reason, durationMs)
      }

      // Branch 2: Magpie-only OR Auto (Magpie primary).
      const profile = await resolveMagpieProfile(ctx, config)
      let priorUsage = { inputTokens: 0, outputTokens: 0 }
      let magpieFailure = null

      if (profile) {
        const magpieRes = await tryMagpieDecisions({
          profile,
          explicitModel: explicitDecisionModel,
          question,
          sliced,
          startedAt,
          signal,
        })
        if (magpieRes.ok) {
          return await recordAndBuildDecisionOutcome({
            decision: magpieRes.decision,
            driver: 'decisions',
            model: magpieRes.model,
            sliced,
            upgradeProbability: magpieRes.upgradeProbability,
            usage: magpieRes.usage,
            startedAt,
          })
        }
        priorUsage = magpieRes.usage
        magpieFailure = magpieRes
      } else {
        magpieFailure = {
          auditStatus: 'fallback',
          reason: 'magpie_not_configured',
          model: null,
          usage: priorUsage,
        }
      }

      // In `magpie_only` mode, NEVER fall back to `ctx.llm`.
      if (strategy === 'magpie_only') {
        const durationMs = Date.now() - startedAt
        await ledger.record({
          status: magpieFailure.auditStatus,
          driver: 'fallback',
          model: magpieFailure.model,
          durationMs,
          inputTokens: priorUsage.inputTokens,
          outputTokens: priorUsage.outputTokens,
          selectedWidgets: [],
          reason: magpieFailure.reason,
        })
        return makeFailClosedResponse(sliced, magpieFailure.reason, durationMs)
      }

      // Branch 3 (`strategy === 'auto'`): Automatic fallback to lightweight `ctx.llm`.
      const llmRes = await tryFallbackLlm({
        question,
        sliced,
        overrideRoute: overrideCheck.route,
        priorUsage,
        startedAt,
        signal,
      })
      if (llmRes.ok) {
        return await recordAndBuildDecisionOutcome({
          decision: llmRes.decision,
          driver: 'llm',
          model: llmRes.model,
          sliced,
          usage: llmRes.usage,
          startedAt,
        })
      }

      const durationMs = Date.now() - startedAt
      const finalAuditStatus = llmRes.auditStatus === 'error'
        ? 'error'
        : (llmRes.reason === 'llm_unavailable' && magpieFailure?.auditStatus === 'error'
          ? 'error'
          : llmRes.auditStatus)
      const finalReason = (llmRes.reason === 'llm_unavailable' && profile && magpieFailure?.reason)
        ? magpieFailure.reason
        : llmRes.reason

      await ledger.record({
        status: finalAuditStatus,
        driver: 'fallback',
        model: llmRes.model ?? magpieFailure?.model ?? null,
        durationMs,
        inputTokens: llmRes.usage.inputTokens,
        outputTokens: llmRes.usage.outputTokens,
        selectedWidgets: [],
        reason: finalReason,
      })
      return makeFailClosedResponse(sliced, finalReason, durationMs)
    } finally {
      activeCalls = Math.max(0, activeCalls - 1)
    }
  }

  async function getAudit(limit) {
    return ledger.summary(limit)
  }

  return {
    getModels,
    decide,
    getAudit,
    clearDiscoveryCache: () => discoveryCache.clear(),
    getActiveCallCount: () => activeCalls,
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
  const contentLength = req.headers?.['content-length']
  if (contentLength && /^\d+$/.test(contentLength) && Number(contentLength) > maxBytes) {
    fail(413, 'request body too large')
  }
  let size = 0
  const chunks = []
  for await (const chunk of req) {
    const bytes = Buffer.from(chunk)
    size += bytes.length
    if (size > maxBytes) fail(413, 'request body too large')
    chunks.push(bytes)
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
