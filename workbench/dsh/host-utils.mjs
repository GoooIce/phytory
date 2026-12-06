/**
 * Shared host-side security, service lookup, and workspace file utilities
 * for `workbench/dsh/` route and tool modules.
 */
import { spawn } from 'node:child_process'
import { lstat, realpath, stat } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'

const DEFAULT_MAX_PATH_LENGTH = 1024
export const DEFAULT_MAX_JSON_BODY = 2 * 1024 * 1024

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
  const raw = Buffer.concat(chunks, size).toString('utf8').trim()
  if (!raw) {
    if (allowEmpty) return {}
    failHostRoute(400, invalidJsonMsg)
  }
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    failHostRoute(400, invalidJsonMsg)
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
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

export function fence(req, trusted, options = {}) {
  const { allowedMethods, requireOriginForNonGet = false } = options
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

  const secFetchSite = req.headers['sec-fetch-site']
  if (typeof secFetchSite === 'string' && secFetchSite.toLowerCase() === 'cross-site') {
    failHostRoute(403, 'cross-site request rejected')
  }

  const origin = req.headers.origin
  if (requireOriginForNonGet && !origin && req.method !== 'GET') {
    failHostRoute(403, 'Origin required')
  }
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

function normalizeHostDriveCase(rawPath) {
  if (process.platform !== 'win32' || typeof rawPath !== 'string') return rawPath
  return rawPath.replace(/^([A-Za-z]):/, (_, drive) => `${drive.toUpperCase()}:`)
}

function isStrictChildPath(candidatePath, rootPath) {
  const normCand = normalizeHostDriveCase(candidatePath)
  const normRoot = normalizeHostDriveCase(rootPath)
  if (normCand === normRoot) return false
  const prefix = normRoot.endsWith(sep) ? normRoot : `${normRoot}${sep}`
  return normCand.startsWith(prefix)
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
    const expected = cur.endsWith(sep) ? `${cur}${seg}` : `${cur}${sep}${seg}`
    if (normalizeHostDriveCase(next) !== normalizeHostDriveCase(expected)) {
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
      if (!linkReal || !isStrictChildPath(linkReal, workspaceReal)) {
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
  if (!isStrictChildPath(targetReal, workspaceReal)) {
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
