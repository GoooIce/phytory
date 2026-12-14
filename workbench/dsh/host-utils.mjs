/**
 * Shared host-side security, service lookup, and workspace file utilities
 * for `workbench/dsh/` route and tool modules.
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { extname, join } from 'node:path'
import {
  DEFAULT_SYMLINK_POLICY,
  resolveConfinedPath,
} from '../../packages/workbench-protocols/src/hardened-local-fs.mjs'

const DEFAULT_MAX_PATH_LENGTH = 1024
export const DEFAULT_MAX_JSON_BODY = 2 * 1024 * 1024

export function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

export function assertSafeTree(root) {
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

const HOST_ROUTE_RESPONSE = Symbol.for('phytory.hostRouteResponse')
export const HOST_ROUTE_RAW_HANDLED = Symbol.for('phytory.hostRouteRawHandled')
const CONNECTION_FETCH_SEGMENT_RE = /^[A-Za-z0-9_$.-]+$/

export class HostRouteError extends Error {
  constructor(status, message, headersOrOptions = {}) {
    super(message)
    this.status = status
    if (
      isPlainObject(headersOrOptions)
      && (Object.hasOwn(headersOrOptions, 'code')
        || Object.hasOwn(headersOrOptions, 'details')
        || Object.hasOwn(headersOrOptions, 'headers'))
    ) {
      this.headers = isPlainObject(headersOrOptions.headers) ? headersOrOptions.headers : {}
      if (headersOrOptions.code !== undefined) this.code = headersOrOptions.code
      if (headersOrOptions.details !== undefined) this.details = headersOrOptions.details
    } else {
      this.headers = isPlainObject(headersOrOptions) ? headersOrOptions : {}
    }
  }
}

export function failHostRoute(status, message, headersOrOptions = {}) {
  throw new HostRouteError(status, message, headersOrOptions)
}

export function formatHostRouteErrorBody(error) {
  return {
    ...(isPlainObject(error?.details) ? error.details : {}),
    error: error?.message ?? 'request failed',
    ...(error?.code ? { code: error.code } : {}),
  }
}

export function hostJsonResponse(body, status = 200, headers = {}) {
  return {
    [HOST_ROUTE_RESPONSE]: true,
    status: Number.isInteger(status) ? status : 200,
    body,
    headers: isPlainObject(headers) ? headers : {},
  }
}

export function isHostJsonResponse(value) {
  return Boolean(value && typeof value === 'object' && value[HOST_ROUTE_RESPONSE] === true)
}

export function sendJson(res, status, value, extraHeaders = {}) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...extraHeaders,
  })
  res.end(JSON.stringify(value))
}

export function fetchJsonResponse(value, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...extraHeaders,
    },
  })
}

export function safeService(ctx, name) {
  if (!ctx) return undefined
  if (typeof ctx.get === 'function') {
    try {
      const value = ctx.get(name)
      if (value !== undefined) return value
    } catch { /* fall through */ }
  }
  try {
    return ctx[name]
  } catch {
    return undefined
  }
}

function parseValidatedJsonObject(raw, {
  allowEmpty = true,
  allowedFields = null,
  invalidJsonMsg = '请求体不是合法的 JSON',
  objectRequiredMsg = '请求体必须是 JSON 对象',
  unknownFieldMsg = 'unknown field',
} = {}) {
  const trimmed = raw.trim()
  if (!trimmed) {
    if (allowEmpty) return {}
    failHostRoute(400, invalidJsonMsg)
  }
  let parsed
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    failHostRoute(400, invalidJsonMsg)
  }
  if (!isPlainObject(parsed) || !assertSafeTree(parsed)) {
    failHostRoute(400, objectRequiredMsg)
  }
  if (allowedFields) {
    const allowed = Array.isArray(allowedFields) ? new Set(allowedFields) : allowedFields
    if (Object.keys(parsed).some(key => !allowed.has(key))) {
      failHostRoute(400, unknownFieldMsg)
    }
  }
  return parsed
}

export async function readJsonBody(req, maxBytesOrOptions = DEFAULT_MAX_JSON_BODY) {
  const opts = typeof maxBytesOrOptions === 'number'
    ? { maxBytes: maxBytesOrOptions }
    : (maxBytesOrOptions ?? {})
  const {
    maxBytes = DEFAULT_MAX_JSON_BODY,
    allowEmpty = true,
    allowedFields = null,
    messages = {},
  } = opts
  const tooLargeMsg = messages.tooLarge ?? '请求体过大'
  const invalidJsonMsg = messages.invalidJson ?? '请求体不是合法的 JSON'
  const objectRequiredMsg = messages.objectRequired ?? '请求体必须是 JSON 对象'
  const unknownFieldMsg = messages.unknownField ?? 'unknown field'

  const contentLength = req?.headers?.['content-length']
  if (contentLength && /^\d+$/.test(String(contentLength)) && Number(contentLength) > maxBytes) {
    failHostRoute(413, tooLargeMsg)
  }
  let size = 0
  const chunks = []
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buf.length
    if (size > maxBytes) failHostRoute(413, tooLargeMsg)
    chunks.push(buf)
  }
  return parseValidatedJsonObject(Buffer.concat(chunks, size).toString('utf8'), {
    allowEmpty,
    allowedFields,
    invalidJsonMsg,
    objectRequiredMsg,
    unknownFieldMsg,
  })
}

/**
 * Streaming byte-capped Fetch `Request` JSON object reader.
 * Cancels the underlying `ReadableStream` reader immediately when exceeding `maxBytes`
 * (-> HTTP 413) and enforces `isPlainObject` + `assertSafeTree` (-> HTTP 400).
 */
export async function readFetchJsonBody(request, maxBytesOrOptions = DEFAULT_MAX_JSON_BODY) {
  const opts = typeof maxBytesOrOptions === 'number'
    ? { maxBytes: maxBytesOrOptions }
    : (maxBytesOrOptions ?? {})
  const {
    maxBytes = DEFAULT_MAX_JSON_BODY,
    allowEmpty = true,
    allowedFields = null,
    messages = {},
  } = opts
  const tooLargeMsg = messages.tooLarge ?? 'request body too large'
  const invalidJsonMsg = messages.invalidJson ?? 'invalid JSON'
  const objectRequiredMsg = messages.objectRequired ?? 'JSON object required'
  const unknownFieldMsg = messages.unknownField ?? 'unknown field'

  const contentLength = request?.headers?.get?.('content-length')
  if (contentLength && /^\d+$/.test(contentLength) && Number(contentLength) > maxBytes) {
    await request.body?.cancel?.().catch(() => {})
    failHostRoute(413, tooLargeMsg)
  }
  if (!request?.body) {
    if (allowEmpty) return {}
    failHostRoute(400, invalidJsonMsg)
  }
  const reader = request.body.getReader()
  const chunks = []
  let size = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      const byteLength = value?.byteLength ?? 0
      size += byteLength
      if (size > maxBytes) {
        await reader.cancel().catch(() => {})
        failHostRoute(413, tooLargeMsg)
      }
      if (byteLength > 0) chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  if (size === 0) {
    if (allowEmpty) return {}
    failHostRoute(400, invalidJsonMsg)
  }
  return parseValidatedJsonObject(Buffer.concat(chunks, size).toString('utf8'), {
    allowEmpty,
    allowedFields,
    invalidJsonMsg,
    objectRequiredMsg,
    unknownFieldMsg,
  })
}

export function validateWorkspaceId(raw, options = {}) {
  const message = typeof options === 'string' ? options : (options?.message ?? '无效的 workspaceId')
  if (typeof raw !== 'string' || !raw.trim() || /[\0/\\]/.test(raw)) {
    failHostRoute(400, message)
  }
  return raw.trim()
}

export function resolveWorkspace(ctx, workspaceId, options = {}) {
  const {
    registryUnavailableMessage = '工作区注册表不可用',
    notFoundMessage = id => `未找到本地工作区：${id}`,
  } = options
  const registry = safeService(ctx, 'workspaceRegistry')
  if (!registry || typeof registry.get !== 'function') {
    failHostRoute(503, registryUnavailableMessage)
  }
  const workspace = registry.get(workspaceId)
  if (!workspace || typeof workspace.path !== 'string' || !workspace.path.trim()) {
    failHostRoute(404, typeof notFoundMessage === 'function' ? notFoundMessage(workspaceId) : notFoundMessage)
  }
  return workspace
}

export function assertTrustedRequestHost(req, trusted) {
  if (typeof req.headers?.host !== 'string' || !req.headers.host) {
    failHostRoute(403, 'untrusted Host header')
  }
  let host
  try {
    host = new URL(`http://${req.headers.host}`)
  } catch {
    failHostRoute(403, 'untrusted Host header')
  }
  if (
    !trusted.has(host.hostname.toLowerCase())
    || host.username
    || host.password
    || host.pathname !== '/'
    || host.search
    || host.hash
  ) {
    failHostRoute(403, 'untrusted Host header')
  }
  return host
}

export function fence(req, trusted, options = {}) {
  const { allowedMethods, requireOriginForNonGet = false } = options
  const host = assertTrustedRequestHost(req, trusted)

  const secFetchSite = req.headers['sec-fetch-site']
  if (typeof secFetchSite === 'string' && secFetchSite.toLowerCase() === 'cross-site') {
    failHostRoute(403, 'cross-site request rejected')
  }

  const origin = req.headers.origin
  if (origin) {
    let parsed
    try {
      parsed = new URL(origin)
    } catch {
      failHostRoute(403, 'invalid Origin')
    }
    const protocol = req.socket?.encrypted ? 'https:' : 'http:'
    if (parsed.protocol !== protocol || parsed.host !== host.host || parsed.origin !== origin) {
      failHostRoute(403, 'untrusted Origin')
    }
  }

  if (Array.isArray(allowedMethods) && allowedMethods.length > 0 && !allowedMethods.includes(req.method)) {
    failHostRoute(405, 'method not allowed', { allow: allowedMethods.join(', ') })
  }

  const isSameOriginFetch = typeof secFetchSite === 'string' && secFetchSite.toLowerCase() === 'same-origin'
  if (requireOriginForNonGet && !origin && !isSameOriginFetch && req.method !== 'GET') {
    failHostRoute(403, 'Origin required')
  }
}

/**
 * Apply the exact same `fence()` security checks (Host, `Sec-Fetch-Site: cross-site`,
 * `Origin`, and optional method allowlist) to a Web Fetch `Request`.
 */
export function fenceFetchRequest(request, url, trusted, options = {}) {
  const hostHeader = request?.headers?.get?.('host')
  const originHeader = request?.headers?.get?.('origin')
  const secFetchSite = request?.headers?.get?.('sec-fetch-site')
  const headers = {
    host: hostHeader || url?.host || '',
    ...(originHeader !== null && originHeader !== undefined ? { origin: originHeader } : {}),
    ...(secFetchSite !== null && secFetchSite !== undefined ? { 'sec-fetch-site': secFetchSite } : {}),
  }
  fence(
    {
      method: request?.method,
      headers,
      socket: { encrypted: url?.protocol === 'https:' },
    },
    trusted,
    options,
  )
}

function escapeRegexLiteral(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function normalizeRouteBasePath(basePath) {
  if (typeof basePath !== 'string') return ''
  const trimmed = basePath.trim()
  if (!trimmed || trimmed === '/') return ''
  const withLeading = trimmed.startsWith('/') ? trimmed : `/${trimmed}`
  return withLeading.replace(/\/+$/, '')
}

function resolveRouteApiPath(specPath, cleanBasePath) {
  const raw = typeof specPath === 'string' ? specPath.trim() : ''
  if (!cleanBasePath) {
    if (!raw) return '/'
    return raw.startsWith('/') ? raw : `/${raw}`
  }
  if (raw === '' || raw === '/') return cleanBasePath
  const normalized = raw.startsWith('/') ? raw : `/${raw}`
  if (normalized === cleanBasePath || normalized.startsWith(`${cleanBasePath}/`)) {
    return normalized
  }
  return `${cleanBasePath}${normalized}`
}

function resolveRouteSubpath(apiPath, cleanBasePath) {
  if (!cleanBasePath) return apiPath
  if (apiPath === cleanBasePath) return '/'
  if (apiPath.startsWith(`${cleanBasePath}/`)) {
    return apiPath.slice(cleanBasePath.length) || '/'
  }
  return apiPath
}

function isParameterizedPath(pathPattern) {
  return pathPattern.split('/').some(seg => seg.startsWith(':') && seg.length > 1)
}

function compileParameterizedPattern(pathPattern) {
  const segments = pathPattern.split('/')
  const paramNames = []
  let literalCount = 0
  let literalChars = 0
  const regexParts = segments.map((seg) => {
    if (seg.startsWith(':') && seg.length > 1) {
      paramNames.push(seg.slice(1))
      return '([^/]+)'
    }
    if (seg.length > 0) {
      literalCount += 1
      literalChars += seg.length
    }
    return escapeRegexLiteral(seg)
  })
  return {
    regex: new RegExp(`^${regexParts.join('/')}$`),
    paramNames,
    specificity: literalCount * 1000 + literalChars,
  }
}

export function isValidConnectionFetchPath(pathname) {
  if (typeof pathname !== 'string' || !pathname.startsWith('/api/')) return false
  const endpoint = pathname.slice('/api/'.length)
  if (!endpoint) return false
  return endpoint
    .split('/')
    .every(seg => seg !== '' && seg !== '.' && seg !== '..' && CONNECTION_FETCH_SEGMENT_RE.test(seg))
}

/**
 * Build paired Node `(req, res)` and Fetch `(request) => Response` handlers from a single
 * declarative route specification, uniformly enforcing `fence`, method allowlists,
 * parameterized & subpath route matching, custom HTTP statuses, structured `HostRouteError`
 * payloads (`{ error, code, ...details }`), streaming byte-capped JSON parsing +
 * `assertSafeTree`, raw/SSE escape hatch, and fail-closed error handling.
 */
export function createDualTransportHandlers({
  routes,
  basePath = null,
  mountPrefix,
  trustedHosts,
  maxBodyBytes = DEFAULT_MAX_JSON_BODY,
  bodyMessages = {
    tooLarge: 'request body too large',
    invalidJson: 'invalid JSON',
    objectRequired: 'JSON object required',
  },
  notFoundMessage = 'not found',
  allowBareSubpaths = true,
  requireOriginForNonGetOnNode = true,
  requireOriginForNonGetOnFetch = false,
  onUnexpectedError = null,
}) {
  const prefix = normalizeMountPrefix(mountPrefix)
  const cleanBasePath = normalizeRouteBasePath(basePath)
  const trusted = trustedHostSet(trustedHosts)
  const staticBuckets = new Map()
  const paramMatchers = []

  const addStatic = (pattern, entry) => {
    let list = staticBuckets.get(pattern)
    if (!list) {
      list = []
      staticBuckets.set(pattern, list)
    }
    list.push(entry)
  }

  const addPattern = (pattern, entry) => {
    if (!pattern) return
    if (isParameterizedPath(pattern)) {
      const compiled = compileParameterizedPattern(pattern)
      paramMatchers.push({ ...compiled, pattern, entry })
      return
    }
    addStatic(pattern, entry)
  }

  let routeIndex = 0
  for (const spec of Array.isArray(routes) ? routes : []) {
    if (!spec || typeof spec.path !== 'string' || typeof spec.handle !== 'function') continue
    const apiPath = resolveRouteApiPath(spec.path, cleanBasePath)
    const subpath = resolveRouteSubpath(apiPath, cleanBasePath)
    const entry = { spec, apiPath, subpath, order: routeIndex }
    routeIndex += 1

    const candidatePatterns = new Set([apiPath, `${prefix}${apiPath}`])
    if (cleanBasePath && apiPath === cleanBasePath) {
      candidatePatterns.add(`${apiPath}/`)
      candidatePatterns.add(`${prefix}${apiPath}/`)
    }
    if (cleanBasePath && allowBareSubpaths) {
      candidatePatterns.add(subpath)
      if (subpath === '/') candidatePatterns.add('')
    }

    for (const pattern of candidatePatterns) {
      addPattern(pattern, entry)
    }
  }

  paramMatchers.sort((a, b) => (b.specificity - a.specificity) || (a.entry.order - b.entry.order))

  const bodyOpts = {
    maxBytes: maxBodyBytes,
    allowEmpty: true,
    messages: bodyMessages,
  }

  const formatUnexpectedError = (error) => {
    if (typeof onUnexpectedError === 'function') {
      const custom = onUnexpectedError(error)
      return {
        status: Number.isInteger(custom?.status) ? custom.status : 500,
        body: custom?.body ?? { error: 'internal error' },
        headers: custom?.headers ?? {},
      }
    }
    return { status: 500, body: { error: 'internal error' }, headers: {} }
  }

  function resolveCandidates(pathname) {
    const staticMatches = staticBuckets.get(pathname)
    if (staticMatches && staticMatches.length > 0) {
      return staticMatches.map(entry => ({ entry, params: {} }))
    }

    const matched = []
    let bestSpecificity = -1
    for (const item of paramMatchers) {
      if (bestSpecificity >= 0 && item.specificity < bestSpecificity) break
      const m = item.regex.exec(pathname)
      if (!m) continue
      const params = {}
      for (let i = 0; i < item.paramNames.length; i += 1) {
        try {
          params[item.paramNames[i]] = decodeURIComponent(m[i + 1])
        } catch {
          failHostRoute(400, 'invalid URL encoding')
        }
      }
      bestSpecificity = item.specificity
      matched.push({ entry: item.entry, params })
    }
    return matched
  }

  function extractSubpath(pathname) {
    const fullBase = cleanBasePath ? `${prefix}${cleanBasePath}` : prefix
    if (pathname === fullBase) return '/'
    if (pathname.startsWith(`${fullBase}/`)) return pathname.slice(fullBase.length) || '/'
    if (cleanBasePath) {
      if (pathname === cleanBasePath) return '/'
      if (pathname.startsWith(`${cleanBasePath}/`)) return pathname.slice(cleanBasePath.length) || '/'
    }
    return pathname || '/'
  }

  async function dispatchMatched(url, method, readBody, signal, extra) {
    const candidates = resolveCandidates(url.pathname)
    if (candidates.length === 0) failHostRoute(404, notFoundMessage)

    const matched = candidates.find(({ entry }) => {
      const methods = entry.spec.methods
      return !Array.isArray(methods) || methods.length === 0 || methods.includes(method)
    })
    if (!matched) {
      const allowed = new Set()
      for (const { entry } of candidates) {
        for (const m of entry.spec.methods ?? []) allowed.add(m)
      }
      failHostRoute(405, 'method not allowed', { allow: [...allowed].join(', ') })
    }

    return matched.entry.spec.handle({
      method,
      url,
      pathname: url.pathname,
      subpath: extractSubpath(url.pathname),
      params: matched.params,
      searchParams: url.searchParams,
      readBody,
      signal,
      ...extra,
    })
  }

  async function nodeHandler(req, res) {
    try {
      fence(req, trusted, { requireOriginForNonGet: requireOriginForNonGetOnNode })
      let url
      try {
        url = new URL(req.url ?? '', 'http://localhost')
      } catch {
        failHostRoute(400, 'invalid request URL')
      }
      const result = await dispatchMatched(
        url,
        req.method,
        (overrideOpts) => readJsonBody(req, overrideOpts ? { ...bodyOpts, ...overrideOpts } : bodyOpts),
        req.signal,
        { req, res, transport: 'node' },
      )
      if (result === HOST_ROUTE_RAW_HANDLED || res.headersSent || res.writableEnded) {
        return
      }
      if (isHostJsonResponse(result)) {
        return sendJson(res, result.status, result.body, result.headers)
      }
      return sendJson(res, 200, result)
    } catch (error) {
      if (res.headersSent || res.writableEnded) return
      if (error instanceof HostRouteError) {
        return sendJson(res, error.status, formatHostRouteErrorBody(error), error.headers)
      }
      const fallback = formatUnexpectedError(error)
      return sendJson(res, fallback.status, fallback.body, fallback.headers)
    }
  }

  async function fetchHandler(request) {
    try {
      let url
      try {
        url = new URL(request.url)
      } catch {
        failHostRoute(400, 'invalid request URL')
      }
      fenceFetchRequest(request, url, trusted, { requireOriginForNonGet: requireOriginForNonGetOnFetch })
      const result = await dispatchMatched(
        url,
        request.method,
        (overrideOpts) => readFetchJsonBody(request, overrideOpts ? { ...bodyOpts, ...overrideOpts } : bodyOpts),
        request.signal,
        { request, transport: 'fetch' },
      )
      if (result instanceof Response) {
        return result
      }
      if (isHostJsonResponse(result)) {
        return fetchJsonResponse(result.body, result.status, result.headers)
      }
      return fetchJsonResponse(result, 200)
    } catch (error) {
      if (error instanceof HostRouteError) {
        return fetchJsonResponse(formatHostRouteErrorBody(error), error.status, error.headers)
      }
      const fallback = formatUnexpectedError(error)
      return fetchJsonResponse(fallback.body, fallback.status, fallback.headers)
    }
  }

  return { nodeHandler, fetchHandler }
}

/**
 * Mount a declarative dual-transport route table on both `ctx.connection.fetch`
 * (via `ctx.inject(['connection'], ...)` with direct fallback, merging exact static `/api/...`
 * paths safely for `dsh-client-connection`) and `ctx.webServer` (either a single `prefix`
 * route at `${prefix}${basePath}` or `exact` per-route registrations), with an optional
 * legacy `ctx.server.route` fallback ONLY when neither `webServer` nor `connection` exists.
 * Returns a unified cleanup disposer.
 */
export function mountDualTransportRoutes(ctx, {
  basePath = null,
  webServerKind = 'prefix',
  webServerLabel = 'workbench host routes',
  mountWebServer = true,
  allowLegacyServerRouteFallback = true,
  routes = [],
  mountPrefix,
  trustedHosts,
  maxBodyBytes = DEFAULT_MAX_JSON_BODY,
  bodyMessages,
  notFoundMessage,
  allowBareSubpaths = true,
  requireOriginForNonGetOnNode = true,
  requireOriginForNonGetOnFetch = false,
  onUnexpectedError = null,
  nodeHandler: existingNodeHandler = null,
  fetchHandler: existingFetchHandler = null,
  extraDisposers = [],
} = {}) {
  const prefix = normalizeMountPrefix(mountPrefix)
  const cleanBasePath = normalizeRouteBasePath(basePath)
  const built = (existingNodeHandler && existingFetchHandler)
    ? { nodeHandler: existingNodeHandler, fetchHandler: existingFetchHandler }
    : createDualTransportHandlers({
        routes,
        basePath: cleanBasePath || null,
        mountPrefix,
        trustedHosts,
        maxBodyBytes,
        ...(bodyMessages ? { bodyMessages } : {}),
        ...(notFoundMessage ? { notFoundMessage } : {}),
        allowBareSubpaths,
        requireOriginForNonGetOnNode,
        requireOriginForNonGetOnFetch,
        onUnexpectedError,
      })
  const nodeHandler = existingNodeHandler ?? built.nodeHandler
  const fetchHandler = existingFetchHandler ?? built.fetchHandler

  const disposers = Array.isArray(extraDisposers) ? [...extraDisposers] : []
  let connectionMounted = false
  let webServerMounted = false

  // Group exact static `/api/...` routes by path so multiple methods on the same path
  // register once without triggering `dsh-client-connection` duplicate route errors,
  // while skipping parameterized `:param` routes that `dsh-client-connection` rejects.
  const groupedFetchSpecs = new Map()
  for (const spec of Array.isArray(routes) ? routes : []) {
    if (!spec || typeof spec.path !== 'string' || spec.fetchMount === false) continue
    const apiPath = resolveRouteApiPath(spec.path, cleanBasePath)
    if (isParameterizedPath(apiPath) || !isValidConnectionFetchPath(apiPath)) continue
    const methods = Array.isArray(spec.methods) && spec.methods.length > 0 ? spec.methods : ['GET']
    let group = groupedFetchSpecs.get(apiPath)
    if (!group) {
      group = {
        path: apiPath,
        methods: new Set(),
        requestBody: spec.requestBody,
        label: spec.label ?? webServerLabel,
      }
      groupedFetchSpecs.set(apiPath, group)
    }
    for (const m of methods) group.methods.add(m)
    if (spec.requestBody === 'streaming') {
      group.requestBody = 'streaming'
    } else if (group.requestBody === undefined && spec.requestBody !== undefined) {
      group.requestBody = spec.requestBody
    }
  }

  const mountConnectionRoutes = (scope, connection) => {
    if (connectionMounted || !connection?.fetch || typeof connection.fetch.register !== 'function') {
      return
    }
    connectionMounted = true
    for (const group of groupedFetchSpecs.values()) {
      const registerOne = () => connection.fetch.register({
        path: group.path,
        methods: [...group.methods],
        requestBody: group.requestBody ?? 'buffered',
        fetch: fetchHandler,
      })
      const dispose = typeof scope?.effect === 'function'
        ? scope.effect(registerOne, group.label)
        : registerOne()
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
    if (directConn) {
      mountConnectionRoutes(ctx, directConn)
    }
  }

  const webServer = mountWebServer ? safeService(ctx, 'webServer') : null
  if (webServer && typeof webServer.register === 'function') {
    if (webServerKind === 'exact') {
      const registeredWebPaths = new Set()
      for (const spec of Array.isArray(routes) ? routes : []) {
        if (!spec || typeof spec.path !== 'string') continue
        const apiPath = resolveRouteApiPath(spec.path, cleanBasePath)
        if (isParameterizedPath(apiPath)) continue
        const fullPath = `${prefix}${apiPath}`
        if (registeredWebPaths.has(fullPath)) continue
        registeredWebPaths.add(fullPath)
        const mountOne = () => webServer.register({
          kind: 'exact',
          path: fullPath,
          handler: nodeHandler,
        })
        const dispose = typeof ctx?.effect === 'function'
          ? ctx.effect(mountOne, spec.webServerLabel ?? spec.label ?? webServerLabel)
          : mountOne()
        if (typeof dispose === 'function') disposers.push(dispose)
        webServerMounted = true
      }
    } else if (cleanBasePath) {
      const mountWeb = () => webServer.register({
        kind: 'prefix',
        path: `${prefix}${cleanBasePath}`,
        handler: nodeHandler,
      })
      const disposeWeb = typeof ctx?.effect === 'function'
        ? ctx.effect(mountWeb, webServerLabel)
        : mountWeb()
      if (typeof disposeWeb === 'function') disposers.push(disposeWeb)
      webServerMounted = true
    }
  }

  // Legacy minimal-mock fallback ONLY when neither `webServer` nor `connection` mounted.
  if (allowLegacyServerRouteFallback && mountWebServer && !webServerMounted && !connectionMounted) {
    const legacyServer = safeService(ctx, 'server')
    if (legacyServer && typeof legacyServer.route === 'function') {
      const targetPaths = []
      if (webServerKind === 'exact') {
        const seen = new Set()
        for (const spec of Array.isArray(routes) ? routes : []) {
          if (!spec || typeof spec.path !== 'string') continue
          const apiPath = resolveRouteApiPath(spec.path, cleanBasePath)
          if (isParameterizedPath(apiPath)) continue
          const fullPath = `${prefix}${apiPath}`
          if (seen.has(fullPath)) continue
          seen.add(fullPath)
          targetPaths.push({ path: fullPath, label: spec.webServerLabel ?? spec.label ?? webServerLabel })
        }
      } else if (cleanBasePath) {
        targetPaths.push({ path: `${prefix}${cleanBasePath}`, label: webServerLabel })
      }
      for (const entry of targetPaths) {
        const mountLegacy = () => legacyServer.route(entry.path, nodeHandler)
        const disposeLegacy = typeof ctx?.effect === 'function'
          ? ctx.effect(mountLegacy, entry.label)
          : mountLegacy()
        if (typeof disposeLegacy === 'function') disposers.push(disposeLegacy)
      }
    }
  }

  const dispose = () => {
    for (const fn of disposers.reverse()) {
      if (typeof fn === 'function') fn()
    }
  }
  dispose.connectionMounted = connectionMounted
  dispose.webServerMounted = webServerMounted
  return dispose
}

export function normalizeRelativeWorkspacePath(rawPath, options = {}) {
  const {
    fieldName = 'workspace path',
    maxLength = DEFAULT_MAX_PATH_LENGTH,
    allowedExtensions = null,
  } = options

  if (typeof rawPath !== 'string') {
    failHostRoute(400, `${fieldName} must be a relative workspace path string`)
  }
  const trimmed = rawPath.trim()
  if (!trimmed || trimmed.length > maxLength) {
    failHostRoute(400, `${fieldName} must be a non-empty relative workspace path`)
  }
  if (trimmed.includes('\0') || trimmed.includes('\\') || /^[A-Za-z]:/.test(trimmed) || trimmed.startsWith('/')) {
    failHostRoute(400, `${fieldName} must be a safe relative workspace path`)
  }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) {
    failHostRoute(400, `${fieldName} contains invalid control characters`)
  }
  const segments = trimmed.split('/')
  if (segments.some(seg => seg === '' || seg === '.' || seg === '..')) {
    failHostRoute(400, `${fieldName} must not contain path traversal or empty segments`)
  }
  if (allowedExtensions) {
    const ext = extname(segments[segments.length - 1]).toLowerCase()
    if (!allowedExtensions.has(ext)) {
      failHostRoute(400, 'unsupported file extension')
    }
  }
  return { normalizedPath: trimmed, segments }
}

export async function resolveSafeWorkspaceFile(workspaceRoot, relativePath, options = {}) {
  const {
    fieldName = 'workspace path',
    allowedExtensions = null,
    maxLength = DEFAULT_MAX_PATH_LENGTH,
    symlinkPolicy = DEFAULT_SYMLINK_POLICY,
  } = options

  const { normalizedPath, segments } = Array.isArray(relativePath)
    ? { normalizedPath: relativePath.join('/'), segments: relativePath }
    : normalizeRelativeWorkspacePath(relativePath, { fieldName, allowedExtensions, maxLength })

  const resolved = await resolveConfinedPath({
    rootDir: workspaceRoot,
    segments,
    symlinkPolicy,
    expect: 'file',
    allowRootSelf: false,
    allowMissing: false,
  })
  if (!resolved.ok) {
    if (resolved.reason === 'invalid_policy') {
      failHostRoute(400, `invalid symlink policy for ${fieldName}`)
    }
    if (resolved.reason === 'root_not_found') {
      failHostRoute(404, `workspace directory unavailable for ${fieldName}`)
    }
    if (resolved.reason === 'unsafe_root') {
      failHostRoute(403, `unsafe workspace directory for ${fieldName}`)
    }
    if (resolved.reason === 'not_found') {
      failHostRoute(404, `${fieldName} not found inside workspace: ${normalizedPath}`)
    }
    if (resolved.reason === 'symlink') {
      failHostRoute(403, `${fieldName} symlink rejected or escapes workspace root: ${normalizedPath}`)
    }
    if (resolved.reason === 'not_file') {
      failHostRoute(400, `${fieldName} is not a regular file: ${normalizedPath}`)
    }
    failHostRoute(403, `${fieldName} escapes workspace root: ${normalizedPath}`)
  }

  return {
    targetReal: resolved.targetReal,
    workspaceReal: resolved.rootReal,
    fileStat: resolved.stat,
    normalizedPath,
  }
}

export function inferSkillSource(skillPath) {
  if (typeof skillPath !== 'string' || !skillPath) return 'unknown'
  const normalized = skillPath.replaceAll('\\', '/')
  if (/^\/(?:Users|home)\/[^/]+\/\.dsh\/skills\//.test(normalized)) return 'user-dsh'
  if (/^\/(?:Users|home)\/[^/]+\/\.agents\/skills\//.test(normalized)) return 'user-agents'
  if (normalized.includes('/.dsh/skills/')) return 'project-dsh'
  if (normalized.includes('/.agents/skills/')) return 'project-agents'
  return 'unknown'
}

/**
 * Detect workspace signals (currently Git presence) for a given working directory.
 */
export function detectGitWorkspaceSignals(cwd) {
  if (typeof cwd !== 'string' || !cwd.trim()) return []
  const signals = []
  try {
    if (existsSync(join(cwd, '.git'))) {
      signals.push('git')
    }
  } catch { /* non-existent or unreadable cwd */ }
  return signals
}

/**
 * Resolve effective workspace CWD from `sessionId` -> `workspaceId` -> `workingDirectory` -> `defaultCwd`.
 */
export function resolveWorkspaceCwd(
  ctx,
  { sessionId = null, workspaceId = null, defaultCwd = null, fallbackToProcessCwd = false } = {},
) {
  if (sessionId) {
    const sessions = safeService(ctx, 'sessions')
    if (sessions) {
      const live = typeof sessions.get === 'function'
        ? sessions.get(sessionId)
        : (typeof sessions.sessionOf === 'function' ? sessions.sessionOf(sessionId) : undefined)
      const candidate = live?.cwd ?? live?.workingDirectory ?? live?.meta?.cwd
      if (typeof candidate === 'string' && candidate.trim()) {
        return candidate.trim()
      }
      if (typeof sessions.list === 'function') {
        const listed = sessions.list()
        if (Array.isArray(listed)) {
          const match = listed.find((item) => item && item.id === sessionId)
          const listCwd = match?.cwd ?? match?.workingDirectory ?? match?.meta?.cwd
          if (typeof listCwd === 'string' && listCwd.trim()) {
            return listCwd.trim()
          }
        }
      }
    }
  }
  if (workspaceId) {
    const registry = safeService(ctx, 'workspaceRegistry')
    if (registry && typeof registry.get === 'function') {
      const workspace = registry.get(workspaceId)
      if (typeof workspace?.path === 'string' && workspace.path.trim()) {
        return workspace.path.trim()
      }
    }
  }
  const workingDir = safeService(ctx, 'workingDirectory')
  if (typeof workingDir?.defaultDirectory === 'string' && workingDir.defaultDirectory.trim()) {
    return workingDir.defaultDirectory.trim()
  }
  if (typeof defaultCwd === 'string' && defaultCwd.trim()) {
    return defaultCwd.trim()
  }
  return fallbackToProcessCwd ? process.cwd() : null
}

export function normalizeMountPrefix(mountPrefix) {
  return typeof mountPrefix === 'string' && mountPrefix.startsWith('/') && mountPrefix.length > 1
    ? mountPrefix.replace(/\/+$/, '')
    : '/thoughtdag'
}

export function trustedHostSet(trustedHosts = []) {
  return new Set([
    'localhost',
    '127.0.0.1',
    '[::1]',
    ...(Array.isArray(trustedHosts) ? trustedHosts : []).map(host => String(host).toLowerCase()),
  ])
}

// eslint-disable-next-line no-control-regex
const SYSTEM_OPEN_CONTROL_RE = /[\u0000-\u001f\u007f]/

/**
 * Build a safe, non-shell OS opener invocation for a local path or URL.
 * On Windows, NEVER invokes `cmd /c start` (which expands `&`, `|`, `^`, `%VAR%`).
 * Uses `rundll32.exe url.dll,FileProtocolHandler` for URLs and `explorer.exe` for local paths
 * with `shell: false`.
 */
export function buildSystemOpenCommand(target, { platform = process.platform, kind = 'auto' } = {}) {
  if (typeof target !== 'string' || !target.trim() || SYSTEM_OPEN_CONTROL_RE.test(target)) {
    throw new TypeError('invalid target for system opener')
  }
  const cleanTarget = target.trim()
  const resolvedKind = kind === 'auto'
    ? (/^https?:\/\//i.test(cleanTarget) ? 'url' : 'path')
    : kind

  if (platform === 'darwin') {
    return { command: 'open', args: [cleanTarget], options: { shell: false } }
  }
  if (platform === 'win32') {
    if (resolvedKind === 'url') {
      return {
        command: 'rundll32.exe',
        args: ['url.dll,FileProtocolHandler', cleanTarget],
        options: { shell: false },
      }
    }
    return {
      command: 'explorer.exe',
      args: [cleanTarget],
      options: { shell: false },
    }
  }
  return { command: 'xdg-open', args: [cleanTarget], options: { shell: false } }
}

/**
 * Open a local path or external URL using the OS default handler without invoking a shell.
 */
export function openWithSystemDefault(target, {
  kind = 'auto',
  platform = process.platform,
  spawnFn = spawn,
  detached = true,
} = {}) {
  if (process.env.PHYTORY_DISABLE_SYSTEM_OPEN === '1') {
    return Promise.resolve({ opened: false })
  }
  let spec
  try {
    spec = buildSystemOpenCommand(target, { platform, kind })
  } catch {
    return Promise.resolve({ opened: false })
  }
  return new Promise((resolveOpen) => {
    try {
      const child = spawnFn(spec.command, spec.args, {
        detached,
        stdio: 'ignore',
        shell: false,
      })
      child.once('error', () => resolveOpen({ opened: false }))
      if (typeof child.unref === 'function') child.unref()
      resolveOpen({ opened: true })
    } catch {
      resolveOpen({ opened: false })
    }
  })
}
