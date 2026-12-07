/**
 * Shared host-side security, service lookup, and workspace file utilities
 * for `workbench/dsh/` route and tool modules.
 */
import { spawn } from 'node:child_process'
import { lstat, realpath, stat } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'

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

export class HostRouteError extends Error {
  constructor(status, message, headers = {}) {
    super(message)
    this.status = status
    this.headers = headers
  }
}

export function failHostRoute(status, message, headers = {}) {
  throw new HostRouteError(status, message, headers)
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

  if (requireOriginForNonGet && !origin && req.method !== 'GET') {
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

/**
 * Build paired Node `(req, res)` and Fetch `(request) => Response` handlers from a single
 * declarative route specification, uniformly enforcing `fence`, method allowlists,
 * streaming byte-capped JSON parsing + `assertSafeTree`, and fail-closed error handling.
 */
export function createDualTransportHandlers({
  routes,
  mountPrefix,
  trustedHosts,
  maxBodyBytes = DEFAULT_MAX_JSON_BODY,
  bodyMessages = {
    tooLarge: 'request body too large',
    invalidJson: 'invalid JSON',
    objectRequired: 'JSON object required',
  },
  requireOriginForNonGetOnNode = true,
  requireOriginForNonGetOnFetch = false,
  onUnexpectedError = null,
}) {
  const prefix = normalizeMountPrefix(mountPrefix)
  const trusted = trustedHostSet(trustedHosts)
  const routeByPath = new Map()
  for (const spec of Array.isArray(routes) ? routes : []) {
    if (!spec || typeof spec.path !== 'string' || typeof spec.handle !== 'function') continue
    routeByPath.set(spec.path, spec)
    routeByPath.set(`${prefix}${spec.path}`, spec)
  }

  const bodyOpts = {
    maxBytes: maxBodyBytes,
    allowEmpty: true,
    messages: bodyMessages,
  }

  const formatUnexpectedError = (error) => {
    if (typeof onUnexpectedError === 'function') {
      const custom = onUnexpectedError(error)
      return {
        status: Number.isInteger(custom?.status) ? custom.status : 200,
        body: custom?.body ?? { error: 'internal error' },
        headers: custom?.headers ?? {},
      }
    }
    return { status: 500, body: { error: 'internal error' }, headers: {} }
  }

  async function dispatchMatched(url, method, readBody, signal, extra) {
    const route = routeByPath.get(url.pathname)
    if (!route) failHostRoute(404, 'not found')
    if (Array.isArray(route.methods) && route.methods.length > 0 && !route.methods.includes(method)) {
      failHostRoute(405, 'method not allowed', { allow: route.methods.join(', ') })
    }
    return route.handle({
      method,
      pathname: url.pathname,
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
        () => readJsonBody(req, bodyOpts),
        req.signal,
        { req },
      )
      return sendJson(res, 200, result)
    } catch (error) {
      if (error instanceof HostRouteError) {
        return sendJson(res, error.status, { error: error.message }, error.headers)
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
        () => readFetchJsonBody(request, bodyOpts),
        request.signal,
        { request },
      )
      return fetchJsonResponse(result, 200)
    } catch (error) {
      if (error instanceof HostRouteError) {
        return fetchJsonResponse({ error: error.message }, error.status, error.headers)
      }
      const fallback = formatUnexpectedError(error)
      return fetchJsonResponse(fallback.body, fallback.status, fallback.headers)
    }
  }

  return { nodeHandler, fetchHandler }
}

/**
 * Mount a declarative dual-transport route table on both `ctx.connection.fetch`
 * (via `ctx.inject(['connection'], ...)` with direct fallback) and `ctx.webServer`
 * (either a single `prefix` route at `${prefix}${basePath}` or `exact` per-route
 * registrations), returning a unified cleanup disposer.
 */
export function mountDualTransportRoutes(ctx, {
  basePath = null,
  webServerKind = 'prefix',
  webServerLabel = 'workbench host routes',
  routes = [],
  mountPrefix,
  trustedHosts,
  maxBodyBytes = DEFAULT_MAX_JSON_BODY,
  bodyMessages,
  requireOriginForNonGetOnNode = true,
  requireOriginForNonGetOnFetch = false,
  onUnexpectedError = null,
  nodeHandler: existingNodeHandler = null,
  fetchHandler: existingFetchHandler = null,
  extraDisposers = [],
} = {}) {
  const prefix = normalizeMountPrefix(mountPrefix)
  const built = (existingNodeHandler && existingFetchHandler)
    ? { nodeHandler: existingNodeHandler, fetchHandler: existingFetchHandler }
    : createDualTransportHandlers({
        routes,
        mountPrefix,
        trustedHosts,
        maxBodyBytes,
        ...(bodyMessages ? { bodyMessages } : {}),
        requireOriginForNonGetOnNode,
        requireOriginForNonGetOnFetch,
        onUnexpectedError,
      })
  const nodeHandler = existingNodeHandler ?? built.nodeHandler
  const fetchHandler = existingFetchHandler ?? built.fetchHandler

  const disposers = Array.isArray(extraDisposers) ? [...extraDisposers] : []
  let connectionMounted = false

  const mountConnectionRoutes = (scope, connection) => {
    if (connectionMounted || !connection?.fetch || typeof connection.fetch.register !== 'function') {
      return
    }
    connectionMounted = true
    for (const spec of routes) {
      const registerOne = () => connection.fetch.register({
        path: spec.path,
        methods: spec.methods,
        ...(spec.requestBody !== undefined ? { requestBody: spec.requestBody } : {}),
        fetch: fetchHandler,
      })
      const dispose = typeof scope?.effect === 'function'
        ? scope.effect(registerOne, spec.label ?? webServerLabel)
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

  const webServer = safeService(ctx, 'webServer')
  if (webServer && typeof webServer.register === 'function') {
    if (webServerKind === 'exact') {
      for (const spec of routes) {
        const mountOne = () => webServer.register({
          kind: 'exact',
          path: `${prefix}${spec.path}`,
          handler: nodeHandler,
        })
        const dispose = typeof ctx?.effect === 'function'
          ? ctx.effect(mountOne, spec.webServerLabel ?? spec.label ?? webServerLabel)
          : mountOne()
        if (typeof dispose === 'function') disposers.push(dispose)
      }
    } else if (basePath) {
      const mountWeb = () => webServer.register({
        kind: 'prefix',
        path: `${prefix}${basePath}`,
        handler: nodeHandler,
      })
      const disposeWeb = typeof ctx?.effect === 'function'
        ? ctx.effect(mountWeb, webServerLabel)
        : mountWeb()
      if (typeof disposeWeb === 'function') disposers.push(disposeWeb)
    }
  }

  return () => {
    for (const dispose of disposers.reverse()) {
      if (typeof dispose === 'function') dispose()
    }
  }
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
  } = options

  const { normalizedPath, segments } = Array.isArray(relativePath)
    ? { normalizedPath: relativePath.join('/'), segments: relativePath }
    : normalizeRelativeWorkspacePath(relativePath, { fieldName, allowedExtensions, maxLength })

  const wsStat = await stat(workspaceRoot).catch(() => null)
  if (!wsStat?.isDirectory()) {
    failHostRoute(404, `workspace directory unavailable for ${fieldName}`)
  }
  const workspaceReal = await realpath(workspaceRoot)

  let cur = workspaceReal
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i]
    const next = resolve(cur, seg)
    if (next !== cur + sep + seg) {
      failHostRoute(403, `${fieldName} contains invalid path segment`)
    }
    let st
    try {
      st = await lstat(next)
    } catch (error) {
      if (error?.code === 'ENOENT') {
        failHostRoute(404, `${fieldName} not found inside workspace: ${normalizedPath}`)
      }
      throw error
    }
    if (st.isSymbolicLink()) {
      const linkReal = await realpath(next).catch(() => null)
      if (!linkReal || !linkReal.startsWith(workspaceReal + sep)) {
        failHostRoute(403, `${fieldName} symlink escapes workspace root: ${normalizedPath}`)
      }
    }
    cur = next
  }

  const targetReal = await realpath(cur).catch(error => {
    if (error?.code === 'ENOENT') {
      failHostRoute(404, `${fieldName} not found inside workspace: ${normalizedPath}`)
    }
    throw error
  })
  if (!targetReal.startsWith(workspaceReal + sep)) {
    failHostRoute(403, `${fieldName} escapes workspace root: ${normalizedPath}`)
  }
  const fileStat = await stat(targetReal)
  if (!fileStat.isFile()) {
    failHostRoute(400, `${fieldName} is not a regular file: ${normalizedPath}`)
  }
  return { targetReal, workspaceReal, fileStat, normalizedPath }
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
