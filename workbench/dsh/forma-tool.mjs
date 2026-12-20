/**
 * Compact base managed `dsh` tool `run_forma` wrapping the standalone Forma CLI
 * binary (ADR-0021).
 *
 * Guarantees:
 * - Direct `execFile` invocation with `shell: false` and stdin (`-`) piping (no shell quoting drift)
 * - Strict API key & secret environment variable stripping; exposes `PHYTORY_FORMA_BIN` without mutating `PATH`
 * - Strict Canvas Workspace Binding confinement: bound workspaces confine all input/output/import paths
 *   inside canonical workspace root (blocking `..`, external absolute paths, control chars, and symlink escapes);
 *   unbound turns force `--no-fs` and fail-closed on any disk export, file read, or import dir
 * - Active task registry tracking (`kind: 'forma_tool'`) with guaranteed cleanup on error/timeout
 * - Structured JSON return payload (`ok`, `subcommand`, `command`, `artifacts`, `exportedPaths`, `readFiles`,
 *   `inspectedPath`, `manifoldOk`, `timedOut`, `provenance`) feeding deterministic Tool-Read Receipts and Output Citations
 */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { accessSync, constants as fsConstants, createReadStream, existsSync, lstatSync, realpathSync, statSync } from 'node:fs'
import { lstat, mkdir, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, extname, join, posix as posixPath, resolve, sep, win32 as win32Path } from 'node:path'
import { fileURLToPath } from 'node:url'
import { getSharedActiveTasksRegistry, isSecretEnvKey } from './active-tasks-registry.mjs'
import {
  normalizeRelativeWorkspacePath,
  resolveSafeWorkspaceFile,
  safeService,
  validateWorkspaceId,
} from './host-utils.mjs'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

export const FORMA_TOOL_NAME = 'run_forma'
export const FORMA_SUBCOMMANDS = Object.freeze(['eval', 'render', 'draw', 'inspect', 'lint', 'spec'])
export const FORMA_ACTIONS = FORMA_SUBCOMMANDS

const FORMA_SUBCOMMAND_SET = new Set(FORMA_SUBCOMMANDS)
const FORBIDDEN_FORMA_MCP_RE = /forma-mcp/i
const WIN_SCRIPT_EXT_RE = /\.(?:cmd|bat)$/i
const FORMA_VIEWS = Object.freeze(['quad', 'front', 'back', 'right', 'left', 'top', 'iso'])
const FORMA_VIEW_SET = new Set(FORMA_VIEWS)
const FORMA_UNITS = Object.freeze(['m', 'cm', 'mm', 'um', 'in', 'ft'])
const FORMA_UNIT_SET = new Set(FORMA_UNITS)
const FORMA_DIALECTS = Object.freeze(['pipe', 'compact'])
const FORMA_DIALECT_SET = new Set(FORMA_DIALECTS)
const FORMA_SPEC_TOPICS = Object.freeze(['deform', 'curves', 'uv', 'remesh', 'scene'])
const FORMA_SPEC_TOPIC_SET = new Set(FORMA_SPEC_TOPICS)

const EVAL_OUT_EXTENSIONS = new Set(['.glb', '.stl', '.obj', '.3mf', '.step', '.stp'])
const RENDER_OUT_EXTENSIONS = new Set(['.png'])
const DRAW_OUT_EXTENSIONS = new Set(['.svg'])
const INSPECT_FILE_EXTENSIONS = new Set(['.glb', '.obj', '.stl'])

const DEFAULT_TIMEOUT_MS = 60_000
const MIN_TIMEOUT_MS = 1_000
const MAX_TIMEOUT_MS = 120_000
const MAX_BUFFER_BYTES = 10 * 1024 * 1024
const MAX_STDOUT_CHARS = 64 * 1024
const MAX_STDERR_CHARS = 16 * 1024
const MIN_RENDER_SIZE = 32
const MAX_RENDER_SIZE = 2048

const EXTRA_SECRET_ENV_RE = /(?:_KEY|_SECRET|_TOKEN|_PASSWORD|_PASSWD|_COOKIE|_CREDENTIAL|AUTHORIZATION)$/i
const BUILD_HINT = 'node scripts/build_forma_runtime.mjs'
const FORMA_DISTRIBUTION_BOUNDARY = 'aggregate-standalone-binary'
const SHA256_HEX_RE = /^[0-9a-f]{64}$/

async function sha256FileAsync(filePath) {
  return new Promise((resolveHash, rejectHash) => {
    const hash = createHash('sha256')
    const stream = createReadStream(filePath)
    stream.on('data', chunk => hash.update(chunk))
    stream.on('error', rejectHash)
    stream.on('end', () => resolveHash(hash.digest('hex')))
  })
}

async function scanFormaDirNoSymlinkOrMcp(currentAbs, prefix = '') {
  const entries = await readdir(currentAbs, { withFileTypes: true })
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isSymbolicLink()) {
      return `Unexpected symbolic link in Forma runtime: ${rel}`
    }
    if (FORBIDDEN_FORMA_MCP_RE.test(entry.name)) {
      return `Forbidden forma-mcp artifact found in Forma runtime: ${rel}`
    }
    if (entry.isDirectory()) {
      const nestedError = await scanFormaDirNoSymlinkOrMcp(join(currentAbs, entry.name), rel)
      if (nestedError) return nestedError
    }
  }
  return null
}

function resolveSafeManifestRelPath(rootAbs, relPath, label) {
  if (typeof relPath !== 'string' || !relPath.trim()) {
    throw new Error(`Forma runtime.json missing ${label} relative path`)
  }
  if (
    relPath.includes('\0')
    || relPath.includes('\\')
    || relPath.startsWith('/')
    || /^[A-Za-z]:/.test(relPath)
  ) {
    throw new Error(`Forma runtime.json ${label} is invalid: ${relPath}`)
  }
  const segments = relPath.split('/')
  if (segments.some(seg => !seg || seg === '.' || seg === '..')) {
    throw new Error(`Forma runtime.json ${label} escapes runtime root: ${relPath}`)
  }
  const abs = resolve(rootAbs, relPath)
  if (!abs.startsWith(rootAbs + sep)) {
    throw new Error(`Forma runtime.json ${label} escapes runtime root: ${relPath}`)
  }
  return abs
}

async function verifyBundledFormaAsync(executable) {
  const runtimeRoot = dirname(resolve(executable))
  const manifestPath = join(runtimeRoot, 'runtime.json')
  let manifestStat
  try {
    manifestStat = await lstat(manifestPath)
  } catch (err) {
    if (err?.code === 'ENOENT') return { ok: true }
    return { ok: false, reason: `Unable to inspect Forma runtime.json: ${err?.message ?? String(err)}` }
  }
  if (manifestStat.isSymbolicLink() || !manifestStat.isFile()) {
    return { ok: false, reason: 'Forma runtime.json must be a regular non-symlink file' }
  }

  try {
    const realRoot = await realpath(runtimeRoot)
    const treeError = await scanFormaDirNoSymlinkOrMcp(runtimeRoot)
    if (treeError) return { ok: false, reason: treeError }

    let manifest
    try {
      manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
    } catch (err) {
      return { ok: false, reason: `Invalid JSON in Forma runtime.json: ${err.message}` }
    }
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
      return { ok: false, reason: 'Forma runtime.json must be a JSON object' }
    }
    if (manifest.schemaVersion !== 1) {
      return { ok: false, reason: `Unsupported Forma runtime.json schemaVersion: ${String(manifest.schemaVersion)}` }
    }
    if (manifest.distributionBoundary !== FORMA_DISTRIBUTION_BOUNDARY) {
      return { ok: false, reason: `Unsupported Forma runtime.json distributionBoundary: ${String(manifest.distributionBoundary)}` }
    }
    if (Array.isArray(manifest.symlinks) && manifest.symlinks.length > 0) {
      return { ok: false, reason: `Forma runtime.json declares forbidden symlinks: ${manifest.symlinks.join(', ')}` }
    }
    if (typeof manifest.executable !== 'string' || FORBIDDEN_FORMA_MCP_RE.test(manifest.executable)) {
      return { ok: false, reason: `Invalid executable in Forma runtime.json: ${String(manifest.executable)}` }
    }
    const manifestExeAbs = resolveSafeManifestRelPath(runtimeRoot, manifest.executable, 'executable')
    if (manifestExeAbs !== resolve(executable)) {
      return { ok: false, reason: `Forma executable does not match runtime.json executable: ${manifest.executable}` }
    }
    if (!manifest.files || typeof manifest.files !== 'object' || Array.isArray(manifest.files)) {
      return { ok: false, reason: 'Forma runtime.json missing files integrity map' }
    }
    if (!manifest.files[manifest.executable] || !manifest.files.LICENSE) {
      return { ok: false, reason: 'Forma runtime.json files map missing executable or LICENSE digest' }
    }

    for (const [relFile, expectedSha] of Object.entries(manifest.files)) {
      if (FORBIDDEN_FORMA_MCP_RE.test(relFile)) {
        return { ok: false, reason: `Forbidden forma-mcp entry in Forma runtime.json: ${relFile}` }
      }
      const absTarget = resolveSafeManifestRelPath(runtimeRoot, relFile, `files[${relFile}]`)
      const st = await lstat(absTarget)
      if (st.isSymbolicLink() || !st.isFile() || st.size <= 0) {
        return { ok: false, reason: `Forma runtime file (${relFile}) must be a non-empty regular file` }
      }
      const realTarget = await realpath(absTarget)
      if (!realTarget.startsWith(realRoot + sep)) {
        return { ok: false, reason: `Forma runtime file (${relFile}) escapes runtime root` }
      }
      if (typeof expectedSha !== 'string' || !SHA256_HEX_RE.test(expectedSha)) {
        return { ok: false, reason: `Invalid SHA-256 digest in Forma runtime.json for ${relFile}` }
      }
      const actualSha = await sha256FileAsync(absTarget)
      if (actualSha !== expectedSha) {
        return { ok: false, reason: `Forma runtime integrity mismatch for ${relFile}` }
      }
    }
    return { ok: true }
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) }
  }
}

export class FormaToolError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'FormaToolError'
    this.code = code
  }
}

function formaExecutableName(platform = process.platform) {
  return platform === 'win32' ? 'forma.exe' : 'forma'
}

function basenameForPlatform(rawPath, platform = process.platform) {
  return (platform === 'win32' ? win32Path : posixPath).basename(String(rawPath))
}

function isForbiddenFormaCandidate(rawPath, platform = process.platform) {
  const base = basenameForPlatform(rawPath, platform)
  if (FORBIDDEN_FORMA_MCP_RE.test(base)) return true
  if (platform === 'win32' && WIN_SCRIPT_EXT_RE.test(base)) return true
  return false
}

function isUsableBinaryFile(candidate, { platform = process.platform, rejectSymlink = false, requireExec = platform !== 'win32' } = {}) {
  try {
    const st = rejectSymlink ? lstatSync(candidate) : statSync(candidate)
    if (rejectSymlink && st.isSymbolicLink()) return false
    if (!st.isFile()) return false
    if (requireExec && platform !== 'win32') {
      accessSync(candidate, fsConstants.X_OK)
    }
    return true
  } catch {
    return false
  }
}

function searchPathForBinary(exeName, pathValue, { existsSyncFn = null, platform = process.platform } = {}) {
  if (typeof pathValue !== 'string' || !pathValue.trim()) return null
  const pathSep = platform === 'win32' ? ';' : ':'
  const candidateNames = platform === 'win32' ? ['forma.exe'] : [exeName]
  for (const rawDir of pathValue.split(pathSep)) {
    const dir = rawDir.trim().replace(/^"+|"+$/g, '')
    if (!dir) continue
    for (const name of candidateNames) {
      const candidate = join(dir, name)
      if (isForbiddenFormaCandidate(candidate, platform)) continue
      try {
        if (existsSyncFn) {
          if (existsSyncFn(candidate)) return candidate
        } else if (isUsableBinaryFile(candidate, { platform, rejectSymlink: false, requireExec: platform !== 'win32' })) {
          return candidate
        }
      } catch {
        /* ignore inaccessible PATH entries */
      }
    }
  }
  return null
}

/**
 * Resolve the Forma CLI executable following ADR-0021 §4 priority:
 * 1. Explicit `options.formaBin` (e.g. from `runtime-overlay.json`)
 * 2. Dev-assembled `.build/runtime/forma/<exe>` (rejecting `forma-mcp` and symlinks)
 * 3. `env.PHYTORY_FORMA_BIN` (rejecting `forma-mcp`, missing, non-file, or non-executable)
 * 4. System `PATH` lookup for `forma` (POSIX) or `forma.exe` (Windows; never `.cmd`/`.bat`)
 * 5. `{ executable: null, binaryMode: 'unavailable' }` (never throws on startup)
 */
export function resolveFormaBinary(options = {}) {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const repoRoot = options.repoRoot ?? REPO_ROOT
  const customExistsSyncFn = typeof options.existsSyncFn === 'function' ? options.existsSyncFn : null
  const exeName = formaExecutableName(platform)

  if (typeof options.formaBin === 'string' && options.formaBin.trim()) {
    const configured = options.formaBin.trim()
    if (isForbiddenFormaCandidate(configured, platform)) {
      return { executable: null, binaryMode: 'unavailable' }
    }
    return { executable: configured, binaryMode: 'configured' }
  }

  const devRuntimeDir = join(resolve(repoRoot), '.build', 'runtime', 'forma')
  const devCandidate = join(devRuntimeDir, exeName)
  const hasStrayMcp = !customExistsSyncFn
    && (existsSync(join(devRuntimeDir, 'forma-mcp')) || existsSync(join(devRuntimeDir, 'forma-mcp.exe')))
  if (!hasStrayMcp && !isForbiddenFormaCandidate(devCandidate, platform)) {
    const devOk = customExistsSyncFn
      ? customExistsSyncFn(devCandidate)
      : isUsableBinaryFile(devCandidate, { platform, rejectSymlink: true, requireExec: platform !== 'win32' })
    if (devOk) {
      return { executable: devCandidate, binaryMode: 'dev-runtime' }
    }
  }

  if (typeof env?.PHYTORY_FORMA_BIN === 'string' && env.PHYTORY_FORMA_BIN.trim()) {
    const envCandidate = env.PHYTORY_FORMA_BIN.trim()
    if (!isForbiddenFormaCandidate(envCandidate, platform)) {
      const envOk = customExistsSyncFn
        ? customExistsSyncFn(envCandidate)
        : isUsableBinaryFile(envCandidate, { platform, rejectSymlink: false, requireExec: platform !== 'win32' })
      if (envOk) {
        return { executable: envCandidate, binaryMode: 'env' }
      }
    }
  }

  if (typeof options.whichFn === 'function') {
    const found = options.whichFn(exeName)
    if (typeof found === 'string' && found.trim()) {
      const trimmedFound = found.trim()
      if (!isForbiddenFormaCandidate(trimmedFound, platform)) {
        return { executable: trimmedFound, binaryMode: 'system-path' }
      }
    }
  } else {
    const fromPath = searchPathForBinary(exeName, env?.PATH ?? env?.Path ?? '', {
      existsSyncFn: customExistsSyncFn,
      platform,
    })
    if (fromPath) {
      return { executable: fromPath, binaryMode: 'system-path' }
    }
  }
  return { executable: null, binaryMode: 'unavailable' }
}

function isSensitiveEnvKey(key) {
  if (key === 'PHYTORY_FORMA_BIN') return false
  return isSecretEnvKey(key) || EXTRA_SECRET_ENV_RE.test(key)
}

/**
 * Build a minimal, secret-stripped environment for Forma CLI subprocesses.
 * Injects `PHYTORY_FORMA_BIN` when available without mutating `PATH`.
 */
export function buildSanitizedFormaEnv(envOverride = null, { formaBin = null, baseEnv = process.env, platform = process.platform } = {}) {
  const env = {}
  if (platform === 'win32') {
    const sysRoot = baseEnv?.SYSTEMROOT || 'C:\\Windows'
    env.SYSTEMROOT = sysRoot
    env.COMSPEC = baseEnv?.COMSPEC || `${sysRoot}\\System32\\cmd.exe`
    env.PATH = baseEnv?.PATH ?? baseEnv?.Path ?? ''
    if (typeof baseEnv?.PATHEXT === 'string' && baseEnv.PATHEXT) env.PATHEXT = baseEnv.PATHEXT
    if (typeof baseEnv?.USERPROFILE === 'string' && baseEnv.USERPROFILE) env.USERPROFILE = baseEnv.USERPROFILE
    env.TEMP = baseEnv?.TEMP || tmpdir()
    env.TMP = baseEnv?.TMP || tmpdir()
  } else {
    env.PATH = baseEnv?.PATH ?? ''
    env.HOME = baseEnv?.HOME ?? ''
    env.LANG = baseEnv?.LANG ?? 'C.UTF-8'
    env.LC_ALL = baseEnv?.LC_ALL ?? 'C.UTF-8'
    if (typeof baseEnv?.TMPDIR === 'string' && baseEnv.TMPDIR) {
      env.TMPDIR = baseEnv.TMPDIR
    }
  }

  if (envOverride && typeof envOverride === 'object') {
    for (const [key, value] of Object.entries(envOverride)) {
      if (value === undefined) delete env[key]
      else env[key] = String(value)
    }
  }

  if (typeof formaBin === 'string' && formaBin.trim()) {
    env.PHYTORY_FORMA_BIN = formaBin.trim()
  } else if (typeof baseEnv?.PHYTORY_FORMA_BIN === 'string' && baseEnv.PHYTORY_FORMA_BIN.trim()) {
    env.PHYTORY_FORMA_BIN = baseEnv.PHYTORY_FORMA_BIN.trim()
  }

  for (const key of Object.keys(env)) {
    if (isSensitiveEnvKey(key)) delete env[key]
  }
  return env
}

function tryCanonicalPathSync(rawPath) {
  if (typeof rawPath !== 'string' || !rawPath.trim()) return null
  const resolved = resolve(rawPath.trim())
  try {
    return realpathSync(resolved)
  } catch {
    return resolved
  }
}

async function tryCanonicalDir(rawPath) {
  if (typeof rawPath !== 'string' || !rawPath.trim()) return null
  const resolved = resolve(rawPath.trim())
  const st = await stat(resolved).catch(() => null)
  if (!st?.isDirectory()) return null
  return realpath(resolved).catch(() => null)
}

function normalizeWindowsDriveCase(rawPath, platform = process.platform) {
  if (platform !== 'win32' || typeof rawPath !== 'string') return rawPath
  return rawPath.replace(/^([A-Za-z]):/, (_, drive) => `${drive.toUpperCase()}:`)
}

function joinDirectChild(parentDir, segment, pathSep = sep) {
  return parentDir.endsWith(pathSep) ? `${parentDir}${segment}` : `${parentDir}${pathSep}${segment}`
}

export function isPathInsideRoot(candidatePath, rootPath, { allowSame = true, platform = process.platform } = {}) {
  if (typeof candidatePath !== 'string' || !candidatePath || typeof rootPath !== 'string' || !rootPath) {
    return false
  }
  const pathSep = platform === 'win32' ? '\\' : '/'
  const normCandidate = normalizeWindowsDriveCase(candidatePath, platform)
  const normRoot = normalizeWindowsDriveCase(rootPath, platform)
  if (normCandidate === normRoot) return allowSame
  const prefix = normRoot.endsWith(pathSep) ? normRoot : `${normRoot}${pathSep}`
  return normCandidate.startsWith(prefix)
}

export function assertDirectChildSegment(cur, seg, { fieldName = 'path', normalizedPath = seg, platform = process.platform } = {}) {
  const pathMod = platform === 'win32' ? win32Path : posixPath
  const next = pathMod.resolve(cur, seg)
  const expected = joinDirectChild(cur, seg, pathMod.sep)
  if (normalizeWindowsDriveCase(next, platform) !== normalizeWindowsDriveCase(expected, platform)) {
    throw new FormaToolError('FORMA_PATH_VIOLATION', `${fieldName} escapes workspace root: ${normalizedPath}`)
  }
  return next
}

function isSameOrChildPath(candidateReal, rootReal, platform = process.platform) {
  return isPathInsideRoot(candidateReal, rootReal, { allowSame: true, platform })
}

function collectInternalDirSets(ctx, options) {
  const internalTrees = new Set()
  const internalExact = new Set()
  const addTree = (raw) => {
    const canon = tryCanonicalPathSync(raw)
    if (canon) internalTrees.add(normalizeWindowsDriveCase(canon))
  }
  const addExact = (raw) => {
    const canon = tryCanonicalPathSync(raw)
    if (canon) internalExact.add(normalizeWindowsDriveCase(canon))
  }

  addTree(options.stateDir ?? options.config?.stateDir)
  addTree(options.dshHomeDir ?? options.config?.dshHomeDir)
  addTree(process.env.DSH_HOME)
  addTree(process.env.PHYTORY_DSH_HOME)

  const workingDir = safeService(ctx, 'workingDirectory')
  addExact(workingDir?.defaultDirectory)
  addExact(process.cwd())

  return { internalTrees, internalExact }
}

function isInternalOrHostDefault(candidateReal, { internalTrees, internalExact }) {
  for (const tree of internalTrees) {
    if (isSameOrChildPath(candidateReal, tree)) return true
  }
  return internalExact.has(normalizeWindowsDriveCase(candidateReal))
}

async function resolveBoundWorkspace({ ctx, options, exec }) {
  const registry = options.workspaceRegistry ?? safeService(ctx, 'workspaceRegistry')
  const internalSets = collectInternalDirSets(ctx, options)

  // 1. Trusted host/harness `exec.workspaceId` ONLY (never LLM tool arguments)
  const explicitWsId = typeof exec?.workspaceId === 'string' && exec.workspaceId.trim()
    ? exec.workspaceId.trim()
    : null
  if (explicitWsId) {
    let validId
    try {
      validId = validateWorkspaceId(explicitWsId)
    } catch {
      throw new FormaToolError('FORMA_INVALID_WORKSPACE', `Invalid workspaceId: ${explicitWsId}`)
    }
    if (!registry || typeof registry.get !== 'function') {
      throw new FormaToolError('FORMA_WORKSPACE_UNAVAILABLE', 'Workspace registry is unavailable to resolve workspaceId')
    }
    const ws = registry.get(validId)
    const wsReal = await tryCanonicalDir(ws?.path)
    if (!wsReal) {
      throw new FormaToolError('FORMA_WORKSPACE_NOT_FOUND', `Bound workspace not found: ${validId}`)
    }
    return { bound: true, workspaceReal: wsReal, workspaceId: validId }
  }

  // 2. Explicit workspaceDir injected via tool options or exec.workspaceRoot/workspaceDir
  const explicitDir = typeof options.workspaceDir === 'string' && options.workspaceDir.trim()
    ? options.workspaceDir.trim()
    : (typeof exec?.workspaceRoot === 'string' && exec.workspaceRoot.trim()
      ? exec.workspaceRoot.trim()
      : (typeof exec?.workspaceDir === 'string' && exec.workspaceDir.trim() ? exec.workspaceDir.trim() : null))
  if (explicitDir) {
    const dirReal = await tryCanonicalDir(explicitDir)
    if (!dirReal) {
      throw new FormaToolError('FORMA_WORKSPACE_UNAVAILABLE', `Configured workspace directory is unavailable: ${explicitDir}`)
    }
    return { bound: true, workspaceReal: dirReal, workspaceId: null }
  }

  // 3. Derive from live dsh ToolRunContext (`exec.agent`) or `exec.cwd`
  const sessionId = typeof exec?.agent?.id === 'string' && exec.agent.id.trim()
    ? exec.agent.id.trim()
    : (typeof exec?.agent?.session?.id === 'string' && exec.agent.session.id.trim()
      ? exec.agent.session.id.trim()
      : (typeof exec?.sessionId === 'string' && exec.sessionId.trim() ? exec.sessionId.trim() : null))

  const hasRegistryList = Boolean(registry && typeof registry.list === 'function')
  if (hasRegistryList) {
    const listed = registry.list()
    if (Array.isArray(listed)) {
      if (sessionId) {
        const bySession = listed.find(
          ws => ws && Array.isArray(ws.sessionIds) && ws.sessionIds.includes(sessionId) && typeof ws.path === 'string',
        )
        if (bySession) {
          const wsReal = await tryCanonicalDir(bySession.path)
          if (wsReal && !isInternalOrHostDefault(wsReal, { internalTrees: internalSets.internalTrees, internalExact: new Set() })) {
            return { bound: true, workspaceReal: wsReal, workspaceId: bySession.id ?? null }
          }
        }
      }
      const candidateRaw = typeof exec?.agent?.session?.header?.cwd === 'string' && exec.agent.session.header.cwd.trim()
        ? exec.agent.session.header.cwd.trim()
        : (typeof exec?.cwd === 'string' && exec.cwd.trim() ? exec.cwd.trim() : null)
      const candidateReal = await tryCanonicalDir(candidateRaw)
      if (candidateReal && !isInternalOrHostDefault(candidateReal, internalSets)) {
        for (const ws of listed) {
          if (!ws || typeof ws.path !== 'string') continue
          const wsReal = await tryCanonicalDir(ws.path)
          if (wsReal && isSameOrChildPath(candidateReal, wsReal)) {
            return { bound: true, workspaceReal: wsReal, workspaceId: ws.id ?? null }
          }
        }
      }
    }
    // Host has an authoritative workspaceRegistry and this session matched none -> unbound
    return { bound: false, workspaceReal: null, workspaceId: null }
  }

  // 4. Lightweight non-registry context (e.g. unit test passing `{ cwd }`):
  //    accept ONLY if it is a real directory that is NOT process.cwd(), defaultDirectory, stateDir, or dshHomeDir.
  const fallbackRaw = typeof exec?.agent?.session?.header?.cwd === 'string' && exec.agent.session.header.cwd.trim()
    ? exec.agent.session.header.cwd.trim()
    : (typeof exec?.cwd === 'string' && exec.cwd.trim() ? exec.cwd.trim() : null)
  const fallbackReal = await tryCanonicalDir(fallbackRaw)
  if (fallbackReal && !isInternalOrHostDefault(fallbackReal, internalSets)) {
    return { bound: true, workspaceReal: fallbackReal, workspaceId: null }
  }

  return { bound: false, workspaceReal: null, workspaceId: null }
}

async function resolveSafeWorkspaceOutputPath(workspaceReal, rawPath, { fieldName, allowedExtensions }) {
  let parsed
  try {
    parsed = normalizeRelativeWorkspacePath(rawPath, { fieldName, allowedExtensions })
  } catch (err) {
    throw new FormaToolError('FORMA_PATH_VIOLATION', err instanceof Error ? err.message : String(err))
  }
  const { normalizedPath, segments } = parsed

  let cur = workspaceReal
  let missingReached = false
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i]
    const next = assertDirectChildSegment(cur, seg, { fieldName, normalizedPath })
    if (!missingReached) {
      const st = await lstat(next).catch(err => (err?.code === 'ENOENT' ? null : Promise.reject(err)))
      if (!st) {
        missingReached = true
      } else {
        if (st.isSymbolicLink()) {
          throw new FormaToolError('FORMA_PATH_VIOLATION', `${fieldName} symlink path rejected inside workspace: ${normalizedPath}`)
        }
        if (i < segments.length - 1 && !st.isDirectory()) {
          throw new FormaToolError('FORMA_PATH_VIOLATION', `${fieldName} intermediate path segment is not a directory: ${normalizedPath}`)
        }
        if (i === segments.length - 1 && st.isDirectory()) {
          throw new FormaToolError('FORMA_PATH_VIOLATION', `${fieldName} cannot point to an existing directory: ${normalizedPath}`)
        }
      }
    }
    cur = next
  }

  if (!isPathInsideRoot(cur, workspaceReal, { allowSame: false })) {
    throw new FormaToolError('FORMA_PATH_VIOLATION', `${fieldName} escapes workspace root: ${normalizedPath}`)
  }

  return {
    normalizedPath,
    absPath: cur,
    format: extname(normalizedPath).slice(1).toLowerCase(),
  }
}

async function resolveSafeWorkspaceInputFile(workspaceReal, rawPath, { fieldName, allowedExtensions = null }) {
  try {
    const resolved = await resolveSafeWorkspaceFile(workspaceReal, rawPath, {
      fieldName,
      allowedExtensions,
    })
    return {
      normalizedPath: resolved.normalizedPath,
      absPath: resolved.targetReal,
    }
  } catch (err) {
    throw new FormaToolError('FORMA_PATH_VIOLATION', err instanceof Error ? err.message : String(err))
  }
}

async function resolveSafeWorkspaceImportDir(workspaceReal, rawDir) {
  if (rawDir === undefined || rawDir === null) {
    return { normalizedPath: '.', absPath: workspaceReal }
  }
  if (typeof rawDir !== 'string') {
    throw new FormaToolError('FORMA_PATH_VIOLATION', 'allow_import_dir must be a workspace-relative directory path')
  }
  const trimmed = rawDir.trim()
  if (!trimmed || trimmed === '.') {
    return { normalizedPath: '.', absPath: workspaceReal }
  }
  let parsed
  try {
    parsed = normalizeRelativeWorkspacePath(trimmed, { fieldName: 'allow_import_dir' })
  } catch (err) {
    throw new FormaToolError('FORMA_PATH_VIOLATION', err instanceof Error ? err.message : String(err))
  }
  let cur = workspaceReal
  for (const seg of parsed.segments) {
    const next = assertDirectChildSegment(cur, seg, {
      fieldName: 'allow_import_dir',
      normalizedPath: parsed.normalizedPath,
    })
    const st = await lstat(next).catch(() => null)
    if (!st) {
      throw new FormaToolError('FORMA_PATH_VIOLATION', `allow_import_dir not found inside workspace: ${parsed.normalizedPath}`)
    }
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw new FormaToolError('FORMA_PATH_VIOLATION', `allow_import_dir must be a real directory inside workspace: ${parsed.normalizedPath}`)
    }
    cur = next
  }
  const realDir = await realpath(cur)
  if (!isSameOrChildPath(realDir, workspaceReal)) {
    throw new FormaToolError('FORMA_PATH_VIOLATION', `allow_import_dir escapes workspace root: ${parsed.normalizedPath}`)
  }
  return { normalizedPath: parsed.normalizedPath, absPath: realDir }
}

function clipText(value, maxChars) {
  if (typeof value !== 'string') return ''
  if (value.length <= maxChars) return value
  return `${value.slice(0, maxChars)}\n...[truncated ${value.length - maxChars} chars]`
}

function tryParseJson(text) {
  if (typeof text !== 'string') return null
  const trimmed = text.trim()
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null
  try {
    const parsed = JSON.parse(trimmed)
    return parsed !== null && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

export function execFormaSubprocess(bin, argv, { cwd, env, timeout, maxBuffer, input, signal }) {
  return new Promise((resolveRun, rejectRun) => {
    const child = execFile(
      bin,
      argv,
      {
        cwd,
        env,
        shell: false,
        windowsHide: true,
        timeout,
        maxBuffer,
        encoding: 'utf8',
        signal,
      },
      (err, stdout, stderr) => {
        const outStr = typeof stdout === 'string' ? stdout : String(stdout ?? '')
        const errStr = typeof stderr === 'string' ? stderr : String(stderr ?? '')
        if (!err) {
          resolveRun({ exitCode: 0, stdout: outStr, stderr: errStr, timedOut: false, maxBufferExceeded: false, signal: null })
          return
        }
        if (err.code === 'ENOENT') {
          rejectRun(err)
          return
        }
        if (err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
          resolveRun({
            exitCode: null,
            stdout: outStr,
            stderr: errStr,
            timedOut: false,
            maxBufferExceeded: true,
            signal: err.signal ?? null,
          })
          return
        }
        if (err.name === 'AbortError' || signal?.aborted) {
          resolveRun({
            exitCode: null,
            stdout: outStr,
            stderr: errStr,
            timedOut: false,
            maxBufferExceeded: false,
            aborted: true,
            signal: err.signal ?? null,
          })
          return
        }
        if (err.killed && (err.signal === 'SIGTERM' || err.signal === 'SIGKILL' || err.code === null || err.code === undefined)) {
          resolveRun({
            exitCode: null,
            stdout: outStr,
            stderr: errStr,
            timedOut: true,
            maxBufferExceeded: false,
            signal: err.signal ?? 'SIGTERM',
          })
          return
        }
        if (typeof err.code === 'number') {
          resolveRun({
            exitCode: err.code,
            stdout: outStr,
            stderr: errStr,
            timedOut: false,
            maxBufferExceeded: false,
            signal: err.signal ?? null,
          })
          return
        }
        resolveRun({
          exitCode: 1,
          stdout: outStr,
          stderr: errStr || err.message,
          timedOut: false,
          maxBufferExceeded: false,
          signal: err.signal ?? null,
        })
      },
    )

    if (child.stdin) {
      child.stdin.on('error', () => {
        /* ignore EPIPE if child exits before consuming stdin */
      })
      if (typeof input === 'string') {
        child.stdin.end(input, 'utf8')
      } else {
        child.stdin.end()
      }
    }
  })
}

function validateEnumOption(value, validSet, name) {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || !validSet.has(value)) {
    throw new FormaToolError('FORMA_INVALID_ARGS', `${name} must be one of: ${[...validSet].join(', ')}`)
  }
  return value
}

function validateRenderSize(value) {
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isInteger(value) || value < MIN_RENDER_SIZE || value > MAX_RENDER_SIZE) {
    throw new FormaToolError('FORMA_INVALID_ARGS', `size must be an integer between ${MIN_RENDER_SIZE} and ${MAX_RENDER_SIZE}`)
  }
  return value
}

function clampTimeoutMs(value) {
  if (value === undefined) return DEFAULT_TIMEOUT_MS
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new FormaToolError('FORMA_INVALID_ARGS', 'timeout_ms must be a finite number')
  }
  return Math.max(MIN_TIMEOUT_MS, Math.min(MAX_TIMEOUT_MS, Math.floor(value)))
}

function formatSummaryArg(token) {
  return /\s/.test(token) ? JSON.stringify(token) : token
}

function buildUnavailablePayload({ subcommand, command, workspaceBound, noFs, detail = null }) {
  return {
    ok: false,
    code: 'FORMA_BINARY_UNAVAILABLE',
    subcommand,
    command,
    workspaceBound,
    noFs,
    timedOut: false,
    exitCode: null,
    stdout: '',
    stderr: '',
    report: null,
    artifacts: [],
    exportedPaths: [],
    readFiles: [],
    error: [
      'Forma CLI binary is not available.',
      `Run \`${BUILD_HINT}\` (or \`make forma-runtime\`) to assemble the local Forma runtime,`,
      'or set `PHYTORY_FORMA_BIN` to an existing `forma` executable.',
      ...(detail ? [`(${detail})`] : []),
    ].join(' '),
    hint: BUILD_HINT,
    provenance: {
      engine: 'forma',
      binaryMode: 'unavailable',
    },
  }
}

export function buildFormaTool(options = {}) {
  const ctx = options.ctx ?? null
  const execFileFn = typeof options.execFileFn === 'function' ? options.execFileFn : execFormaSubprocess
  const activeTasksRegistry = options.activeTasksRegistry ?? null
  const bundledVerifyCache = new Map()

  return {
    name: FORMA_TOOL_NAME,
    description: [
      'Execute the standalone headless Forma 3D CAD CLI (`eval`, `lint`, `render`, `draw`, `inspect`, `spec`)',
      'via direct `execFile` (`shell: false`) with stdin piping and strict workspace confinement.',
      'When a local workspace is bound, exports `.glb`/`.stl`/`.obj`/`.3mf`/`.step`/`.png`/`.svg` strictly',
      'to workspace-relative paths (compatible with built-in Model3dPreviewView and Source Reader).',
      'When unbound, enforces `--no-fs` and blocks all disk writes/reads.',
    ].join(' '),
    parameters: {
      type: 'object',
      properties: {
        subcommand: {
          type: 'string',
          enum: [...FORMA_SUBCOMMANDS],
          description: 'Forma CLI subcommand: eval, render, draw, inspect, lint, or spec.',
        },
        code: {
          type: 'string',
          description: 'Inline Forma-Pipe or compact script fed via stdin (`-`) for eval, lint, render, or draw.',
        },
        file: {
          type: 'string',
          description: 'Workspace-relative input file (`.forma` script for eval/lint/render/draw; `.glb`/`.obj`/`.stl` mesh for inspect). Requires bound workspace.',
        },
        out: {
          type: 'string',
          description: 'Workspace-relative output file path (mesh for eval; required `.png` for render; required `.svg` for draw). Requires bound workspace.',
        },
        render: {
          type: 'string',
          description: 'Workspace-relative `.png` preview path for `eval --render`. Requires bound workspace.',
        },
        draw: {
          type: 'string',
          description: 'Workspace-relative `.svg` blueprint path for `eval --draw`. Requires bound workspace.',
        },
        view: {
          type: 'string',
          enum: [...FORMA_VIEWS],
          description: 'Camera view for render or eval --render (default quad).',
        },
        size: {
          type: 'integer',
          minimum: MIN_RENDER_SIZE,
          maximum: MAX_RENDER_SIZE,
          description: 'Square pixel dimension for render or eval --render (default 512).',
        },
        scene: {
          type: 'boolean',
          description: 'Pass `--scene` for multi-part assemblies (eval, render, draw).',
        },
        unit: {
          type: 'string',
          enum: [...FORMA_UNITS],
          description: 'Physical length unit for eval, lint, render, draw, or inspect (m, cm, mm, um, in, ft).',
        },
        strict: {
          type: 'boolean',
          description: 'Pass `--strict` (true) or `--no-strict` (false) for eval, lint, render, or draw.',
        },
        critique: {
          type: 'boolean',
          description: 'Pass `--critique` for geometry critique diagnostics in eval.',
        },
        raw_box: {
          type: 'boolean',
          description: 'Pass `--raw-box` in eval or lint.',
        },
        yup: {
          type: 'boolean',
          description: 'Pass `--yup` (true) or `--no-yup` (false) in inspect.',
        },
        dialect: {
          type: 'string',
          enum: [...FORMA_DIALECTS],
          description: 'Script dialect (`pipe` or `compact`) for eval, lint, render, draw, or spec.',
        },
        topic: {
          type: 'string',
          enum: [...FORMA_SPEC_TOPICS],
          description: 'Focused spec topic (`deform`, `curves`, `uv`, `remesh`, `scene`) for spec.',
        },
        gbnf: {
          type: 'boolean',
          description: 'Emit GBNF grammar in `spec`.',
        },
        no_fs: {
          type: 'boolean',
          description: 'Explicitly pass `--no-fs` to disable script filesystem imports even in a bound workspace.',
        },
        allow_import_dir: {
          type: 'string',
          description: 'Optional workspace-relative subdirectory for `--allow-import-dir` (defaults to bound workspace root when bound).',
        },
        timeout_ms: {
          type: 'integer',
          minimum: MIN_TIMEOUT_MS,
          maximum: MAX_TIMEOUT_MS,
          description: 'Execution timeout in milliseconds (default 60000).',
        },
      },
      required: ['subcommand'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args, exec) {
      if (!args || typeof args !== 'object' || Array.isArray(args)) {
        throw new FormaToolError('FORMA_INVALID_ARGS', 'run_forma requires an arguments object')
      }
      if (Object.hasOwn(args, 'workspace_id')) {
        throw new FormaToolError(
          'FORMA_INVALID_ARGS',
          'workspace_id is not an accepted run_forma argument; workspace binding is determined solely by host context.',
        )
      }
      if (args.subcommand === undefined) {
        throw new FormaToolError(
          'FORMA_INVALID_ARGS',
          `subcommand is required and must be one of: ${FORMA_SUBCOMMANDS.join(', ')}`,
        )
      }
      const subcommand = validateEnumOption(args.subcommand, FORMA_SUBCOMMAND_SET, 'subcommand')
      const timeoutMs = clampTimeoutMs(args.timeout_ms)
      const view = validateEnumOption(args.view, FORMA_VIEW_SET, 'view')
      const size = validateRenderSize(args.size)
      const unit = validateEnumOption(args.unit, FORMA_UNIT_SET, 'unit')
      const dialect = validateEnumOption(args.dialect, FORMA_DIALECT_SET, 'dialect')
      const topic = validateEnumOption(args.topic, FORMA_SPEC_TOPIC_SET, 'topic')

      const wsState = await resolveBoundWorkspace({ ctx, options, exec })
      const workspaceBound = wsState.bound
      const workspaceReal = wsState.workspaceReal

      const hasCode = typeof args.code === 'string' && args.code.length > 0
      const hasFile = typeof args.file === 'string' && args.file.trim().length > 0
      const hasOut = typeof args.out === 'string' && args.out.trim().length > 0
      const hasRender = typeof args.render === 'string' && args.render.trim().length > 0
      const hasDraw = typeof args.draw === 'string' && args.draw.trim().length > 0
      const hasAllowImportDir = args.allow_import_dir !== undefined && args.allow_import_dir !== null

      // Validate unbound restrictions fail-closed BEFORE any binary check or spawn
      if (!workspaceBound) {
        if (hasOut || hasRender || hasDraw || subcommand === 'render' || subcommand === 'draw') {
          throw new FormaToolError(
            'FORMA_UNBOUND_FS_DENIED',
            'Unbound canvas enforces `--no-fs`: exporting files (`out`/`render`/`draw`) requires a bound local workspace.',
          )
        }
        if (hasFile || subcommand === 'inspect') {
          throw new FormaToolError(
            'FORMA_UNBOUND_FS_DENIED',
            'Unbound canvas enforces `--no-fs`: reading or inspecting workspace files requires a bound local workspace.',
          )
        }
        if (hasAllowImportDir) {
          throw new FormaToolError(
            'FORMA_UNBOUND_FS_DENIED',
            'Unbound canvas enforces `--no-fs`: `allow_import_dir` requires a bound local workspace.',
          )
        }
      }

      const effectiveNoFs = !workspaceBound || args.no_fs === true
      if (effectiveNoFs && hasAllowImportDir) {
        throw new FormaToolError(
          'FORMA_INVALID_ARGS',
          'Cannot combine `no_fs: true` with `allow_import_dir`.',
        )
      }

      // Subcommand-specific argument validation & path confinement
      const argv = [subcommand]
      const summaryParts = ['forma', subcommand]
      const plannedOutputs = []
      const readFiles = []
      let inspectedRelPath = null
      let stdinInput = null

      const pushFlag = (flag, value = undefined, displayValue = value) => {
        argv.push(flag)
        summaryParts.push(flag)
        if (value !== undefined) {
          argv.push(value)
          summaryParts.push(formatSummaryArg(String(displayValue)))
        }
      }

      if (subcommand === 'spec') {
        if (hasCode || hasFile || hasOut || hasRender || hasDraw || hasAllowImportDir) {
          throw new FormaToolError('FORMA_INVALID_ARGS', '`spec` does not accept `code`, `file`, `out`, `render`, `draw`, or `allow_import_dir`.')
        }
        if (dialect) pushFlag('--dialect', dialect)
        if (topic) pushFlag('--topic', topic)
        if (args.gbnf === true) pushFlag('--gbnf')
      } else if (subcommand === 'inspect') {
        if (hasCode || hasOut || hasRender || hasDraw || hasAllowImportDir) {
          throw new FormaToolError('FORMA_INVALID_ARGS', '`inspect` accepts only workspace-relative `file` (.glb/.obj/.stl), `unit`, and `yup`.')
        }
        if (!hasFile) {
          throw new FormaToolError('FORMA_INVALID_ARGS', '`inspect` requires a workspace-relative `file` (.glb/.obj/.stl).')
        }
        const inputMesh = await resolveSafeWorkspaceInputFile(workspaceReal, args.file, {
          fieldName: 'file',
          allowedExtensions: INSPECT_FILE_EXTENSIONS,
        })
        inspectedRelPath = inputMesh.normalizedPath
        readFiles.push(inputMesh.normalizedPath)
        if (unit) pushFlag('--unit', unit)
        if (args.yup === true) pushFlag('--yup')
        else if (args.yup === false) pushFlag('--no-yup')
        pushFlag('--json')
        argv.push(inputMesh.absPath)
        summaryParts.push(formatSummaryArg(inputMesh.normalizedPath))
      } else {
        // eval | lint | render | draw
        if (hasCode && hasFile) {
          throw new FormaToolError('FORMA_INVALID_ARGS', 'Provide either inline `code` or workspace-relative `file`, not both.')
        }
        if (!hasCode && !hasFile) {
          throw new FormaToolError('FORMA_INVALID_ARGS', `\`${subcommand}\` requires either inline \`code\` or workspace-relative \`file\`.`)
        }
        let resolvedInputFile = null
        if (hasFile) {
          resolvedInputFile = await resolveSafeWorkspaceInputFile(workspaceReal, args.file, {
            fieldName: 'file',
          })
          readFiles.push(resolvedInputFile.normalizedPath)
        } else {
          stdinInput = args.code
        }

        let resolvedImportDir = null
        if (!effectiveNoFs) {
          resolvedImportDir = await resolveSafeWorkspaceImportDir(workspaceReal, args.allow_import_dir)
        }

        if (subcommand === 'eval') {
          if (args.scene === true) pushFlag('--scene')
          if (hasOut) {
            const outTarget = await resolveSafeWorkspaceOutputPath(workspaceReal, args.out, {
              fieldName: 'out',
              allowedExtensions: EVAL_OUT_EXTENSIONS,
            })
            plannedOutputs.push({ ...outTarget, kind: 'mesh' })
            pushFlag('--out', outTarget.absPath, outTarget.normalizedPath)
          }
          if (hasRender) {
            const renderTarget = await resolveSafeWorkspaceOutputPath(workspaceReal, args.render, {
              fieldName: 'render',
              allowedExtensions: RENDER_OUT_EXTENSIONS,
            })
            plannedOutputs.push({ ...renderTarget, kind: 'render' })
            pushFlag('--render', renderTarget.absPath, renderTarget.normalizedPath)
          }
          if (view) pushFlag('--view', view)
          if (size !== undefined) pushFlag('--size', String(size))
          if (hasDraw) {
            const drawTarget = await resolveSafeWorkspaceOutputPath(workspaceReal, args.draw, {
              fieldName: 'draw',
              allowedExtensions: DRAW_OUT_EXTENSIONS,
            })
            plannedOutputs.push({ ...drawTarget, kind: 'drawing' })
            pushFlag('--draw', drawTarget.absPath, drawTarget.normalizedPath)
          }
          if (unit) pushFlag('--unit', unit)
          if (args.strict === true) pushFlag('--strict')
          else if (args.strict === false) pushFlag('--no-strict')
          if (effectiveNoFs) {
            pushFlag('--no-fs')
          } else {
            pushFlag('--allow-import-dir', resolvedImportDir.absPath, resolvedImportDir.normalizedPath)
          }
          if (args.critique === true) pushFlag('--critique')
          if (args.raw_box === true) pushFlag('--raw-box')
          pushFlag('--json')
          if (dialect) pushFlag('--dialect', dialect)
        } else if (subcommand === 'lint') {
          if (hasOut || hasRender || hasDraw) {
            throw new FormaToolError('FORMA_INVALID_ARGS', '`lint` does not accept `out`, `render`, or `draw`.')
          }
          if (unit) pushFlag('--unit', unit)
          if (args.strict === true) pushFlag('--strict')
          else if (args.strict === false) pushFlag('--no-strict')
          if (effectiveNoFs) {
            pushFlag('--no-fs')
          } else {
            pushFlag('--allow-import-dir', resolvedImportDir.absPath, resolvedImportDir.normalizedPath)
          }
          if (args.raw_box === true) pushFlag('--raw-box')
          pushFlag('--json')
          if (dialect) pushFlag('--dialect', dialect)
        } else if (subcommand === 'render') {
          if (!hasOut) {
            throw new FormaToolError('FORMA_INVALID_ARGS', '`render` requires workspace-relative `out` (`.png`).')
          }
          if (hasRender || hasDraw) {
            throw new FormaToolError('FORMA_INVALID_ARGS', '`render` uses `out` for its PNG path (not `render` or `draw`).')
          }
          const outTarget = await resolveSafeWorkspaceOutputPath(workspaceReal, args.out, {
            fieldName: 'out',
            allowedExtensions: RENDER_OUT_EXTENSIONS,
          })
          plannedOutputs.push({ ...outTarget, kind: 'render' })
          if (args.scene === true) pushFlag('--scene')
          if (unit) pushFlag('--unit', unit)
          if (args.strict === true) pushFlag('--strict')
          else if (args.strict === false) pushFlag('--no-strict')
          if (effectiveNoFs) {
            pushFlag('--no-fs')
          } else {
            pushFlag('--allow-import-dir', resolvedImportDir.absPath, resolvedImportDir.normalizedPath)
          }
          if (size !== undefined) pushFlag('--size', String(size))
          if (view) pushFlag('--view', view)
          pushFlag('--out', outTarget.absPath, outTarget.normalizedPath)
          if (dialect) pushFlag('--dialect', dialect)
        } else if (subcommand === 'draw') {
          if (!hasOut) {
            throw new FormaToolError('FORMA_INVALID_ARGS', '`draw` requires workspace-relative `out` (`.svg`).')
          }
          if (hasRender || hasDraw) {
            throw new FormaToolError('FORMA_INVALID_ARGS', '`draw` uses `out` for its SVG path (not `render` or `draw`).')
          }
          const outTarget = await resolveSafeWorkspaceOutputPath(workspaceReal, args.out, {
            fieldName: 'out',
            allowedExtensions: DRAW_OUT_EXTENSIONS,
          })
          plannedOutputs.push({ ...outTarget, kind: 'drawing' })
          if (args.scene === true) pushFlag('--scene')
          if (unit) pushFlag('--unit', unit)
          if (args.strict === true) pushFlag('--strict')
          else if (args.strict === false) pushFlag('--no-strict')
          if (effectiveNoFs) {
            pushFlag('--no-fs')
          } else {
            pushFlag('--allow-import-dir', resolvedImportDir.absPath, resolvedImportDir.normalizedPath)
          }
          pushFlag('--out', outTarget.absPath, outTarget.normalizedPath)
          if (dialect) pushFlag('--dialect', dialect)
        }

        if (resolvedInputFile) {
          argv.push(resolvedInputFile.absPath)
          summaryParts.push(formatSummaryArg(resolvedInputFile.normalizedPath))
        } else {
          argv.push('-')
          summaryParts.push('-')
        }
      }

      const commandSummary = summaryParts.join(' ')

      // Resolve binary AFTER fail-closed path & argument validation
      const resolvedBin = resolveFormaBinary(options)
      if (!resolvedBin.executable) {
        return buildUnavailablePayload({
          subcommand,
          command: commandSummary,
          workspaceBound,
          noFs: effectiveNoFs,
        })
      }

      // Lazy non-blocking SHA-256 & invariant verification on first bundled run_forma call (ADR-0021 / ADR-0043)
      if (resolvedBin.binaryMode === 'configured' || resolvedBin.binaryMode === 'dev-runtime') {
        let verifyPromise = bundledVerifyCache.get(resolvedBin.executable)
        if (!verifyPromise) {
          verifyPromise = verifyBundledFormaAsync(resolvedBin.executable)
          bundledVerifyCache.set(resolvedBin.executable, verifyPromise)
        }
        const verifyRes = await verifyPromise
        if (!verifyRes.ok) {
          return buildUnavailablePayload({
            subcommand,
            command: commandSummary,
            workspaceBound,
            noFs: effectiveNoFs,
            detail: verifyRes.reason,
          })
        }
      }

      // Ensure parent directories exist inside the validated workspace root
      for (const output of plannedOutputs) {
        const parentDir = dirname(output.absPath)
        await mkdir(parentDir, { recursive: true })
        const parentReal = await realpath(parentDir)
        if (!isSameOrChildPath(parentReal, workspaceReal)) {
          throw new FormaToolError('FORMA_PATH_VIOLATION', `Output parent directory escapes workspace root: ${output.normalizedPath}`)
        }
      }

      const env = buildSanitizedFormaEnv(options.env, {
        formaBin: resolvedBin.executable,
        platform: options.platform ?? process.platform,
      })

      const registry = activeTasksRegistry ?? getSharedActiveTasksRegistry()
      const taskId = `forma-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`
      registry.begin({ id: taskId, kind: 'forma_tool', label: `forma:${subcommand}` })

      let runResult
      try {
        runResult = await execFileFn(resolvedBin.executable, argv, {
          cwd: workspaceReal ?? tmpdir(),
          env,
          shell: false,
          timeout: timeoutMs,
          maxBuffer: MAX_BUFFER_BYTES,
          input: stdinInput,
          signal: exec?.signal,
        })
      } catch (err) {
        if (err?.code === 'ENOENT') {
          return buildUnavailablePayload({
            subcommand,
            command: commandSummary,
            workspaceBound,
            noFs: effectiveNoFs,
            detail: 'executable not found on disk',
          })
        }
        return {
          ok: false,
          code: 'FORMA_EXEC_ERROR',
          subcommand,
          command: commandSummary,
          workspaceBound,
          noFs: effectiveNoFs,
          timedOut: false,
          exitCode: null,
          stdout: '',
          stderr: '',
          report: null,
          artifacts: [],
          exportedPaths: [],
          readFiles: [],
          error: err instanceof Error ? err.message : String(err),
          provenance: {
            engine: 'forma',
            binaryMode: resolvedBin.binaryMode,
          },
        }
      } finally {
        registry.finish(taskId)
      }

      const rawStdout = typeof runResult?.stdout === 'string' ? runResult.stdout : ''
      const rawStderr = typeof runResult?.stderr === 'string' ? runResult.stderr : ''
      const timedOut = runResult?.timedOut === true
      const aborted = runResult?.aborted === true
      const maxBufferExceeded = runResult?.maxBufferExceeded === true
      const exitCode = typeof runResult?.exitCode === 'number'
        ? runResult.exitCode
        : (timedOut || aborted || maxBufferExceeded ? null : 0)
      const report = tryParseJson(rawStdout)
      // Preserve valid exports when CLI exits 0 (e.g. `eval --no-strict` with `report.ok === false`)
      const ok = !timedOut && !aborted && !maxBufferExceeded && exitCode === 0
      const manifoldOk = report !== null ? report.ok !== false : undefined

      const verifiedArtifacts = []
      if (ok && plannedOutputs.length > 0) {
        for (const output of plannedOutputs) {
          const st = await stat(output.absPath).catch(() => null)
          if (st?.isFile()) {
            verifiedArtifacts.push({
              path: output.normalizedPath,
              kind: output.kind,
              format: output.format,
            })
          }
        }
      }

      const exportedPaths = verifiedArtifacts.map(item => item.path)
      const verifiedReadFiles = ok ? [...readFiles] : []

      let error
      let code
      if (maxBufferExceeded) {
        code = 'FORMA_OUTPUT_TOO_LARGE'
        error = `Forma ${subcommand} output exceeded maximum buffer size (${MAX_BUFFER_BYTES} bytes)`
      } else if (timedOut) {
        code = 'FORMA_TIMEOUT'
        error = `Forma ${subcommand} timed out after ${timeoutMs}ms`
      } else if (aborted) {
        code = 'FORMA_ABORTED'
        error = `Forma ${subcommand} was cancelled`
      } else if (!ok) {
        code = 'FORMA_NONZERO_EXIT'
        error = (typeof report?.error === 'string' && report.error.trim())
          || clipText(rawStderr.trim(), 400)
          || `Forma ${subcommand} failed with exit code ${String(exitCode)}`
      }

      return {
        ok,
        ...(code ? { code } : {}),
        subcommand,
        command: commandSummary,
        workspaceBound,
        noFs: effectiveNoFs,
        timedOut,
        exitCode,
        stdout: clipText(rawStdout, MAX_STDOUT_CHARS),
        stderr: clipText(rawStderr, MAX_STDERR_CHARS),
        report,
        ...(manifoldOk !== undefined ? { manifoldOk } : {}),
        artifacts: verifiedArtifacts,
        exportedPaths,
        readFiles: verifiedReadFiles,
        ...(ok && inspectedRelPath ? { inspectedPath: inspectedRelPath } : {}),
        ...(error ? { error } : {}),
        provenance: {
          engine: 'forma',
          binaryMode: resolvedBin.binaryMode,
        },
      }
    },
  }
}

export function registerFormaTool(ctx, config = {}) {
  const tools = safeService(ctx, 'tools')
  if (!tools || typeof tools.register !== 'function') {
    return () => {}
  }
  const def = buildFormaTool({
    ctx,
    config,
    formaBin: config?.formaBin,
    stateDir: config?.stateDir,
    dshHomeDir: config?.dshHomeDir,
  })
  const mount = () => {
    const dispose = tools.register(def)
    return () => {
      if (typeof dispose === 'function') dispose()
    }
  }
  if (typeof ctx?.effect === 'function') {
    return ctx.effect(mount, 'workbench forma tool')
  }
  return mount()
}
