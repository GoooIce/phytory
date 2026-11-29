/**
 * Shared host-side security, service lookup, and workspace file utilities
 * for `workbench/dsh/` route and tool modules.
 */
import { spawn } from 'node:child_process'
import { lstat, realpath, stat } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'

const DEFAULT_MAX_PATH_LENGTH = 1024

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
