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
 * - Structured JSON return payload (`ok`, `action`, `command`, `artifacts`, `exportedPaths`, `readFiles`,
 *   `inspectedPath`, `provenance`) feeding deterministic Tool-Read Receipts and Output Citations
 */
import { execFile } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { lstat, mkdir, realpath, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, extname, join, resolve, sep } from 'node:path'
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
export const FORMA_ACTIONS = Object.freeze(['eval', 'render', 'draw', 'inspect', 'lint', 'spec'])
export const FORMA_SUBCOMMANDS = FORMA_ACTIONS

const FORMA_ACTION_SET = new Set(FORMA_ACTIONS)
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

function searchPathForBinary(exeName, pathValue, { existsSyncFn = existsSync, platform = process.platform } = {}) {
  if (typeof pathValue !== 'string' || !pathValue.trim()) return null
  const pathSep = platform === 'win32' ? ';' : ':'
  for (const rawDir of pathValue.split(pathSep)) {
    const dir = rawDir.trim().replace(/^"+|"+$/g, '')
    if (!dir) continue
    const candidate = join(dir, exeName)
    try {
      if (existsSyncFn(candidate)) return candidate
    } catch {
      /* ignore inaccessible PATH entries */
    }
  }
  return null
}

/**
 * Resolve the Forma CLI executable following ADR-0021 priority:
 * 1. Explicit `options.formaBin` (e.g. from `runtime-overlay.json`)
 * 2. `env.PHYTORY_FORMA_BIN`
 * 3. Dev-assembled `.build/runtime/forma/<exe>`
 * 4. System `PATH` lookup for `forma` / `forma.exe`
 * 5. `{ executable: null, binaryMode: 'unavailable' }` (never throws on startup)
 */
export function resolveFormaBinary(options = {}) {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const repoRoot = options.repoRoot ?? REPO_ROOT
  const existsSyncFn = typeof options.existsSyncFn === 'function' ? options.existsSyncFn : existsSync
  const exeName = formaExecutableName(platform)

  if (typeof options.formaBin === 'string' && options.formaBin.trim()) {
    return { executable: options.formaBin.trim(), binaryMode: 'configured' }
  }
  if (typeof env?.PHYTORY_FORMA_BIN === 'string' && env.PHYTORY_FORMA_BIN.trim()) {
    return { executable: env.PHYTORY_FORMA_BIN.trim(), binaryMode: 'env' }
  }
  const devCandidate = join(resolve(repoRoot), '.build', 'runtime', 'forma', exeName)
  if (existsSyncFn(devCandidate)) {
    return { executable: devCandidate, binaryMode: 'dev-runtime' }
  }
  if (typeof options.whichFn === 'function') {
    const found = options.whichFn(exeName)
    if (typeof found === 'string' && found.trim()) {
      return { executable: found.trim(), binaryMode: 'system-path' }
    }
  } else {
    const fromPath = searchPathForBinary(exeName, env?.PATH ?? env?.Path ?? '', { existsSyncFn, platform })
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

function isSameOrChildPath(candidateReal, rootReal) {
  if (!candidateReal || !rootReal) return false
  return candidateReal === rootReal || candidateReal.startsWith(rootReal + sep)
}

function collectInternalDirSets(ctx, options) {
  const internalTrees = new Set()
  const internalExact = new Set()
  const addTree = (raw) => {
    const canon = tryCanonicalPathSync(raw)
    if (canon) internalTrees.add(canon)
  }
  const addExact = (raw) => {
    const canon = tryCanonicalPathSync(raw)
    if (canon) internalExact.add(canon)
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
  return internalExact.has(candidateReal)
}

async function resolveBoundWorkspace({ ctx, options, args, exec }) {
  const registry = options.workspaceRegistry ?? safeService(ctx, 'workspaceRegistry')
  const internalSets = collectInternalDirSets(ctx, options)

  // 1. Explicit workspace_id from args or exec context (strict lookup in workspaceRegistry)
  const explicitWsId = typeof args?.workspace_id === 'string' && args.workspace_id.trim()
    ? args.workspace_id.trim()
    : (typeof exec?.workspaceId === 'string' && exec.workspaceId.trim() ? exec.workspaceId.trim() : null)
  if (explicitWsId) {
    let validId
    try {
      validId = validateWorkspaceId(explicitWsId)
    } catch {
      throw new FormaToolError('FORMA_INVALID_WORKSPACE', `Invalid workspace_id: ${explicitWsId}`)
    }
    if (!registry || typeof registry.get !== 'function') {
      throw new FormaToolError('FORMA_WORKSPACE_UNAVAILABLE', 'Workspace registry is unavailable to resolve workspace_id')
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
    const next = resolve(cur, seg)
    if (next !== cur + sep + seg) {
      throw new FormaToolError('FORMA_PATH_VIOLATION', `${fieldName} escapes workspace root: ${normalizedPath}`)
    }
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

  if (!cur.startsWith(workspaceReal + sep)) {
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
    const next = resolve(cur, seg)
    if (next !== cur + sep + seg) {
      throw new FormaToolError('FORMA_PATH_VIOLATION', `allow_import_dir escapes workspace root: ${parsed.normalizedPath}`)
    }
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

function defaultExecForma(bin, argv, { cwd, env, timeout, maxBuffer, input, signal }) {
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
          resolveRun({ exitCode: 0, stdout: outStr, stderr: errStr, timedOut: false, signal: null })
          return
        }
        if (err.code === 'ENOENT') {
          rejectRun(err)
          return
        }
        if (err.name === 'AbortError' || signal?.aborted) {
          resolveRun({ exitCode: null, stdout: outStr, stderr: errStr, timedOut: false, aborted: true, signal: err.signal ?? null })
          return
        }
        if (err.killed && (err.signal === 'SIGTERM' || err.signal === 'SIGKILL' || err.code === null || err.code === undefined)) {
          resolveRun({ exitCode: null, stdout: outStr, stderr: errStr, timedOut: true, signal: err.signal ?? 'SIGTERM' })
          return
        }
        if (typeof err.code === 'number') {
          resolveRun({ exitCode: err.code, stdout: outStr, stderr: errStr, timedOut: false, signal: err.signal ?? null })
          return
        }
        resolveRun({
          exitCode: 1,
          stdout: outStr,
          stderr: errStr || err.message,
          timedOut: false,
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

function buildUnavailablePayload({ action, command, workspaceBound, noFs, detail = null }) {
  return {
    ok: false,
    code: 'FORMA_BINARY_UNAVAILABLE',
    action,
    subcommand: action,
    command,
    workspaceBound,
    noFs,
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
  const execFileFn = typeof options.execFileFn === 'function' ? options.execFileFn : defaultExecForma
  const activeTasksRegistry = options.activeTasksRegistry ?? null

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
        action: {
          type: 'string',
          enum: [...FORMA_ACTIONS],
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
          description: 'Physical length unit for eval, lint, or inspect (m, cm, mm, um, in, ft).',
        },
        strict: {
          type: 'boolean',
          description: 'Pass `--strict` (true) or `--no-strict` (false) for eval or lint.',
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
          description: 'Script dialect (`pipe` or `compact`) for eval, lint, or spec.',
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
        workspace_id: {
          type: 'string',
          description: 'Optional registered workspace ID resolved via host workspaceRegistry.',
        },
        timeout_ms: {
          type: 'integer',
          minimum: MIN_TIMEOUT_MS,
          maximum: MAX_TIMEOUT_MS,
          description: 'Execution timeout in milliseconds (default 60000).',
        },
      },
      required: ['action'],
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
      const action = validateEnumOption(args.action, FORMA_ACTION_SET, 'action')
      const timeoutMs = clampTimeoutMs(args.timeout_ms)
      const view = validateEnumOption(args.view, FORMA_VIEW_SET, 'view')
      const size = validateRenderSize(args.size)
      const unit = validateEnumOption(args.unit, FORMA_UNIT_SET, 'unit')
      const dialect = validateEnumOption(args.dialect, FORMA_DIALECT_SET, 'dialect')
      const topic = validateEnumOption(args.topic, FORMA_SPEC_TOPIC_SET, 'topic')

      const wsState = await resolveBoundWorkspace({ ctx, options, args, exec })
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
        if (hasOut || hasRender || hasDraw || action === 'render' || action === 'draw') {
          throw new FormaToolError(
            'FORMA_UNBOUND_FS_DENIED',
            'Unbound canvas enforces `--no-fs`: exporting files (`out`/`render`/`draw`) requires a bound local workspace.',
          )
        }
        if (hasFile || action === 'inspect') {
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

      // Action-specific argument validation & path confinement
      const argv = [action]
      const summaryParts = ['forma', action]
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

      if (action === 'spec') {
        if (hasCode || hasFile || hasOut || hasRender || hasDraw || hasAllowImportDir) {
          throw new FormaToolError('FORMA_INVALID_ARGS', '`spec` does not accept `code`, `file`, `out`, `render`, `draw`, or `allow_import_dir`.')
        }
        if (dialect) pushFlag('--dialect', dialect)
        if (topic) pushFlag('--topic', topic)
        if (args.gbnf === true) pushFlag('--gbnf')
      } else if (action === 'inspect') {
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
          throw new FormaToolError('FORMA_INVALID_ARGS', `\`${action}\` requires either inline \`code\` or workspace-relative \`file\`.`)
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

        if (action === 'eval') {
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
        } else if (action === 'lint') {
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
        } else if (action === 'render') {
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
          if (effectiveNoFs) {
            pushFlag('--no-fs')
          } else {
            pushFlag('--allow-import-dir', resolvedImportDir.absPath, resolvedImportDir.normalizedPath)
          }
          if (size !== undefined) pushFlag('--size', String(size))
          if (view) pushFlag('--view', view)
          pushFlag('--out', outTarget.absPath, outTarget.normalizedPath)
        } else if (action === 'draw') {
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
          if (effectiveNoFs) {
            pushFlag('--no-fs')
          } else {
            pushFlag('--allow-import-dir', resolvedImportDir.absPath, resolvedImportDir.normalizedPath)
          }
          pushFlag('--out', outTarget.absPath, outTarget.normalizedPath)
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
          action,
          command: commandSummary,
          workspaceBound,
          noFs: effectiveNoFs,
        })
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
      registry.begin({ id: taskId, kind: 'forma_tool', label: `forma:${action}` })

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
            action,
            command: commandSummary,
            workspaceBound,
            noFs: effectiveNoFs,
            detail: 'executable not found on disk',
          })
        }
        return {
          ok: false,
          code: 'FORMA_EXEC_ERROR',
          action,
          subcommand: action,
          command: commandSummary,
          workspaceBound,
          noFs: effectiveNoFs,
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
      const exitCode = typeof runResult?.exitCode === 'number' ? runResult.exitCode : (runResult?.timedOut || runResult?.aborted ? null : 0)
      const report = tryParseJson(rawStdout)
      const timedOut = runResult?.timedOut === true
      const aborted = runResult?.aborted === true
      const ok = !timedOut && !aborted && exitCode === 0 && report?.ok !== false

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
      if (timedOut) {
        code = 'FORMA_TIMEOUT'
        error = `Forma ${action} timed out after ${timeoutMs}ms`
      } else if (aborted) {
        code = 'FORMA_ABORTED'
        error = `Forma ${action} was cancelled`
      } else if (!ok) {
        code = 'FORMA_NONZERO_EXIT'
        error = (typeof report?.error === 'string' && report.error.trim())
          || clipText(rawStderr.trim(), 400)
          || `Forma ${action} failed with exit code ${String(exitCode)}`
      }

      return {
        ok,
        ...(code ? { code } : {}),
        action,
        subcommand: action,
        command: commandSummary,
        workspaceBound,
        noFs: effectiveNoFs,
        exitCode,
        stdout: clipText(rawStdout, MAX_STDOUT_CHARS),
        stderr: clipText(rawStderr, MAX_STDERR_CHARS),
        report,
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
