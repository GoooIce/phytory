/**
 * Domain Pack MCP Server scoped lazy lifecycle coordinator, managed Node/Python
 * runtime launcher, write-only `optionalCredentials` injector, fail-closed
 * `tools/pre-execute` read/write approval guard, and atomic `0o600` redacted
 * audit log (ADR-0019).
 *
 * Strictly domain-neutral: ZERO discipline hardcoding, ZERO boot-time spawns,
 * ZERO `ctx.provide(...)` calls inside preset scopes (no `leakedServices`),
 * and ZERO secrets/arguments/outputs persisted to audit logs.
 */
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { lstat, mkdir, open, readFile, realpath, rename, unlink } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  DOMAIN_MCP_PROVENANCE_TAG,
  DOMAIN_MCP_SERVER_NAME_RE,
  buildDomainPackCredentialRef,
  formatMcpPublicToolName,
  isForbiddenOptionalCredentialEnvVar,
} from '../../packages/workbench-protocols/src/domain-mode-contract.mjs'
import {
  getAllRegisteredDomainMcpServers,
  getRegisteredDomainMcpServersForPreset,
} from './domain-skill-registry.mjs'
import { safeService } from './host-utils.mjs'

const SENSITIVE_PARENT_ENV_RE = /KEY|PASSWORD|SECRET|TOKEN/i
const MCP_PUBLIC_TOOL_RE = /^mcp__([A-Za-z0-9_-]{1,32})__(.+)$/
const DEFAULT_AUDIT_MAX_ENTRIES = 500
const DEFAULT_MCP_RECONNECT = Object.freeze({
  enabled: true,
  initialDelayMs: 500,
  maxDelayMs: 10_000,
  maxAttempts: 3,
})

/**
 * Under bundled CPython `-I -B`, Python strips CWD and script dir from `sys.path`
 * while keeping external `PYTHONPATH` disabled. Inject `versionDir` and the
 * entry script's directory explicitly so Python MCP servers behave identically
 * across dev and packaged builds without honoring hostile `PYTHONPATH`.
 */
export const PYTHON_MCP_ENTRY_BOOTSTRAP = [
  'import os, runpy, sys',
  'pack_dir = sys.argv[1]',
  'entry_path = sys.argv[2]',
  'entry_dir = os.path.dirname(entry_path)',
  'if entry_dir and entry_dir not in sys.path: sys.path.insert(0, entry_dir)',
  'if pack_dir and pack_dir not in sys.path: sys.path.insert(0, pack_dir)',
  'sys.argv = [entry_path, *sys.argv[3:]]',
  "runpy.run_path(entry_path, run_name='__main__')",
].join('\n')

const evaluatedPreExecuteCalls = new WeakSet()
const auditWriteQueues = new Map()
const presetCoordinators = new Map()

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isSupportedNodeProxyUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return true
  try {
    const parsed = new URL(raw.trim())
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

function canEnableNodeUseEnvProxy(baseEnv = process.env) {
  for (const key of ['HTTP_PROXY', 'http_proxy', 'HTTPS_PROXY', 'https_proxy']) {
    const val = baseEnv?.[key]
    if (val !== undefined && val !== '' && !isSupportedNodeProxyUrl(String(val))) {
      return false
    }
  }
  return true
}

/**
 * Scrub credential-shaped variables, `DSH_*`, and external Python path overrides
 * from parent environment while preserving proxy routing variables.
 */
export function scrubMcpParentEnv(baseEnv = process.env) {
  const clean = {}
  for (const [key, value] of Object.entries(baseEnv || {})) {
    if (value === undefined) continue
    const upper = key.toUpperCase()
    if (SENSITIVE_PARENT_ENV_RE.test(key)) continue
    if (upper.startsWith('DSH_')) continue
    if (upper === 'PYTHONPATH' || upper === 'PYTHONHOME' || upper === 'PYTHONSTARTUP') continue
    clean[key] = String(value)
  }
  return clean
}

/**
 * Resolve declared `optionalCredentials` from the write-only host credential
 * service (`ctx.credentials`). Checks pack-scoped ref first, then direct `envVar`
 * ref fallback. Unconfigured keys are omitted so MCP servers gracefully degrade
 * to zero-key public quota mode.
 */
export async function resolveServerOptionalCredentials({
  packId,
  optionalCredentials = [],
  credentialsService = null,
} = {}) {
  const out = {}
  if (!Array.isArray(optionalCredentials) || optionalCredentials.length === 0) {
    return out
  }
  if (!credentialsService || typeof credentialsService.resolve !== 'function') {
    return out
  }

  for (const cred of optionalCredentials) {
    if (!isPlainObject(cred) || typeof cred.envVar !== 'string' || !cred.envVar.trim()) continue
    const envVar = cred.envVar.trim()
    if (isForbiddenOptionalCredentialEnvVar(envVar)) continue

    const packScopedRef = typeof cred.credentialRef === 'string' && cred.credentialRef.trim()
      ? cred.credentialRef.trim()
      : buildDomainPackCredentialRef(packId, envVar)

    let resolved
    try {
      resolved = await credentialsService.resolve(packScopedRef)
    } catch {
      resolved = undefined
    }
    if (!resolved || typeof resolved.value !== 'string' || resolved.value.length === 0) {
      try {
        resolved = await credentialsService.resolve(envVar)
      } catch {
        resolved = undefined
      }
    }
    if (resolved && typeof resolved.value === 'string' && resolved.value.length > 0) {
      out[envVar] = resolved.value
    }
  }
  return out
}

async function resolveContainedMcpEntry(packVersionDir, relEntry) {
  if (typeof packVersionDir !== 'string' || !packVersionDir.trim()) {
    throw new Error('MCP stdio server requires an unpacked packVersionDir')
  }
  if (typeof relEntry !== 'string' || !relEntry.trim() || relEntry.includes('\0') || relEntry.includes('\\')) {
    throw new Error(`Invalid MCP entry path: ${String(relEntry)}`)
  }
  const cleanRel = relEntry.trim().replace(/^\.\//, '')
  if (!cleanRel || cleanRel.startsWith('/') || cleanRel.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')) {
    throw new Error(`Unsafe relative MCP entry path: ${cleanRel}`)
  }

  const rootLst = await lstat(packVersionDir)
  if (rootLst.isSymbolicLink() || !rootLst.isDirectory()) {
    throw new Error('packVersionDir must be a non-symlink directory')
  }
  const realPackDir = await realpath(packVersionDir)

  const target = resolve(realPackDir, cleanRel)
  if (!target.startsWith(realPackDir + sep)) {
    throw new Error(`MCP entry escapes packVersionDir: ${cleanRel}`)
  }
  const entryLst = await lstat(target)
  if (entryLst.isSymbolicLink() || !entryLst.isFile()) {
    throw new Error(`MCP entry must be a regular non-symlink file: ${cleanRel}`)
  }
  const realEntry = await realpath(target)
  if (!realEntry.startsWith(realPackDir + sep)) {
    throw new Error(`MCP entry realpath escapes packVersionDir: ${cleanRel}`)
  }

  return { realPackDir, realEntry }
}

/**
 * Build a validated `@deepseek-ai/dsh-mcp-client` configuration object for a
 * single active domain-pack MCP server. Returns `null` when the server is
 * disabled or lacks required remote HTTPS authorization (fail-closed).
 */
export async function buildMcpClientConfigForServer({
  packId,
  packVersionDir,
  server,
  optionalCredentialEnv = {},
  nodeBin = process.execPath,
  pythonBin = null,
  baseEnv = process.env,
  failOnStartupError = false,
  reconnect = DEFAULT_MCP_RECONNECT,
} = {}) {
  if (!isPlainObject(server) || typeof server.serverName !== 'string' || !DOMAIN_MCP_SERVER_NAME_RE.test(server.serverName)) {
    return null
  }
  if (server.enabled === false || server.active === false) {
    return null
  }
  if (server.endpointScope === 'remote_https' && server.remoteAuthorized !== true) {
    return null
  }
  if (Object.hasOwn(server, 'command') && server.command !== undefined && server.command !== null) {
    throw new Error(`mcpServers[${server.serverName}]: arbitrary shell command is forbidden`)
  }

  const common = {
    serverName: server.serverName,
    ...(typeof server.toolCallTimeoutMs === 'number' ? { toolCallTimeoutMs: server.toolCallTimeoutMs } : {}),
    ...(typeof server.maxInstructionBytes === 'number' ? { maxInstructionBytes: server.maxInstructionBytes } : {}),
    failOnStartupError: Boolean(failOnStartupError),
    reconnect: { ...DEFAULT_MCP_RECONNECT, ...(isPlainObject(reconnect) ? reconnect : {}) },
  }

  if (server.transport === 'streamable-http') {
    if (typeof server.url !== 'string' || !server.url.trim()) {
      throw new Error(`mcpServers[${server.serverName}]: streamable-http requires url`)
    }
    return {
      ...common,
      transport: 'streamable-http',
      url: server.url.trim(),
      headers: isPlainObject(server.headers) ? { ...server.headers } : {},
    }
  }

  if (server.transport !== 'stdio') {
    throw new Error(`mcpServers[${server.serverName}]: unsupported transport "${String(server.transport)}"`)
  }

  if (server.runtime !== 'node' && server.runtime !== 'python') {
    throw new Error(`mcpServers[${server.serverName}]: unsupported stdio runtime "${String(server.runtime)}"`)
  }

  const { realPackDir, realEntry } = await resolveContainedMcpEntry(packVersionDir, server.entry)
  const userArgs = Array.isArray(server.args) ? server.args.map((a) => String(a)) : []

  const safeOptionalEnv = {}
  for (const [k, v] of Object.entries(optionalCredentialEnv || {})) {
    if (typeof v === 'string' && v.length > 0 && !isForbiddenOptionalCredentialEnvVar(k)) {
      safeOptionalEnv[k] = v
    }
  }

  const sharedEnv = {
    PHYTORY_PACK_ID: String(packId || ''),
    PHYTORY_PACK_DIR: realPackDir,
    PHYTORY_DATASET_READONLY: '1',
    PHYTORY_MCP_SERVER_NAME: server.serverName,
    PHYTORY_MCP_PROVENANCE: DOMAIN_MCP_PROVENANCE_TAG,
  }

  if (server.runtime === 'node') {
    const nodeEnv = {
      ...sharedEnv,
      ELECTRON_RUN_AS_NODE: '1',
      ...(canEnableNodeUseEnvProxy(baseEnv) ? { NODE_USE_ENV_PROXY: '1' } : {}),
      ...safeOptionalEnv,
    }
    return {
      ...common,
      transport: 'stdio',
      command: nodeBin || process.execPath,
      args: [realEntry, ...userArgs],
      env: nodeEnv,
      cwd: realPackDir,
    }
  }

  const resolvedPython =
    (typeof pythonBin === 'string' && pythonBin.trim())
    || (process.platform === 'win32' ? 'python' : 'python3')

  const pyEnv = {
    ...sharedEnv,
    PYTHONDONTWRITEBYTECODE: '1',
    OMP_NUM_THREADS: '2',
    OPENBLAS_NUM_THREADS: '2',
    MKL_NUM_THREADS: '2',
    VECLIB_MAXIMUM_THREADS: '2',
    NUMEXPR_NUM_THREADS: '2',
    ...safeOptionalEnv,
  }

  return {
    ...common,
    transport: 'stdio',
    command: resolvedPython,
    args: ['-I', '-B', '-c', PYTHON_MCP_ENTRY_BOOTSTRAP, realPackDir, realEntry, ...userArgs],
    env: pyEnv,
    cwd: realPackDir,
  }
}

/**
 * Fail-closed read/write pre-execute approval policy for all `mcp__*` tool calls
 * (ADR-0019). Silent allow ONLY when:
 *   (a) tool belongs to a registered bundled local `stdio` MCP server, AND
 *   (b) server declares `readOnly === true`, AND
 *   (c) exact tool name statically exists in `declaredTools` with `readOnly === true`.
 */
export function evaluateMcpToolPreExecutePolicy(toolName, servers = []) {
  if (typeof toolName !== 'string' || !toolName.startsWith('mcp__')) {
    return { handled: false }
  }

  const parsed = MCP_PUBLIC_TOOL_RE.exec(toolName)
  if (!parsed) {
    return {
      handled: true,
      decision: 'require_approval',
      reasonCode: 'unrecognized_mcp_tool',
      packId: null,
      serverName: null,
      toolName,
      rawToolName: null,
      transport: null,
      endpointScope: null,
      provenance: DOMAIN_MCP_PROVENANCE_TAG,
      reason: `Unrecognized MCP tool "${toolName}" requires Runtime Host Approval`,
      displayReason: {
        en: `Unrecognized external MCP tool "${toolName}" requires approval before execution.`,
        zh: `未识别的外部 MCP 工具「${toolName}」需要经过运行时宿主审批后方可执行。`,
      },
    }
  }

  const [, serverName, rawToolName] = parsed
  const list = Array.isArray(servers) ? servers : []
  const server = list.find((item) => isPlainObject(item) && item.serverName === serverName) ?? null

  if (!server) {
    return {
      handled: true,
      decision: 'require_approval',
      reasonCode: 'unregistered_mcp_server',
      packId: null,
      serverName,
      toolName,
      rawToolName,
      transport: null,
      endpointScope: null,
      provenance: DOMAIN_MCP_PROVENANCE_TAG,
      reason: `MCP server "${serverName}" is not registered in the verified domain pack manifest; approval required`,
      displayReason: {
        en: `External MCP server "${serverName}" is not a verified read-only bundled server; approval required for "${rawToolName}".`,
        zh: `外部 MCP 服务「${serverName}」未在已验签领域包清单中声明为只读本地服务，调用「${rawToolName}」需经审批。`,
      },
    }
  }

  const packId = typeof server.packId === 'string' ? server.packId : null
  const transport = typeof server.transport === 'string' ? server.transport : null
  const endpointScope = typeof server.endpointScope === 'string'
    ? server.endpointScope
    : (transport === 'stdio' ? 'local_stdio' : 'remote_https')

  if (endpointScope === 'remote_https') {
    return {
      handled: true,
      decision: 'require_approval',
      reasonCode: 'remote_https_mcp_requires_approval',
      packId,
      serverName,
      toolName,
      rawToolName,
      transport,
      endpointScope,
      provenance: DOMAIN_MCP_PROVENANCE_TAG,
      reason: `Remote HTTPS MCP tool "${toolName}" always requires Runtime Host Approval`,
      displayReason: {
        en: `Remote HTTPS MCP server "${serverName}" tool "${rawToolName}" sends data outside this machine and requires approval.`,
        zh: `远端 HTTPS MCP 服务「${serverName}」工具「${rawToolName}」涉及远端外连，必须经运行时宿主审批。`,
      },
    }
  }

  if (transport !== 'stdio' || endpointScope !== 'local_stdio') {
    return {
      handled: true,
      decision: 'require_approval',
      reasonCode: 'http_mcp_requires_approval',
      packId,
      serverName,
      toolName,
      rawToolName,
      transport,
      endpointScope,
      provenance: DOMAIN_MCP_PROVENANCE_TAG,
      reason: `Non-stdio HTTP MCP tool "${toolName}" requires Runtime Host Approval`,
      displayReason: {
        en: `HTTP MCP server "${serverName}" tool "${rawToolName}" requires Runtime Host Approval.`,
        zh: `HTTP MCP 服务「${serverName}」工具「${rawToolName}」需经运行时宿主审批后执行。`,
      },
    }
  }

  if (server.readOnly !== true) {
    return {
      handled: true,
      decision: 'require_approval',
      reasonCode: 'server_not_read_only',
      packId,
      serverName,
      toolName,
      rawToolName,
      transport,
      endpointScope,
      provenance: DOMAIN_MCP_PROVENANCE_TAG,
      reason: `MCP server "${serverName}" is not declared readOnly: true; approval required for "${rawToolName}"`,
      displayReason: {
        en: `MCP server "${serverName}" may perform write or side-effect operations; approval required for "${rawToolName}".`,
        zh: `MCP 服务「${serverName}」未声明为只读，调用「${rawToolName}」可能产生写入或副作用，需经审批。`,
      },
    }
  }

  const declaredTools = Array.isArray(server.declaredTools) ? server.declaredTools : []
  const declared = declaredTools.find(
    (t) =>
      isPlainObject(t) &&
      typeof t.name === 'string' &&
      t.name === rawToolName &&
      formatMcpPublicToolName(serverName, t.name) === toolName,
  ) ?? null

  if (!declared) {
    return {
      handled: true,
      decision: 'require_approval',
      reasonCode: 'undeclared_mcp_tool',
      packId,
      serverName,
      toolName,
      rawToolName,
      transport,
      endpointScope,
      provenance: DOMAIN_MCP_PROVENANCE_TAG,
      reason: `MCP tool "${toolName}" is not statically declared in manifest.mcpServers[${serverName}].declaredTools; fail-closed approval required`,
      displayReason: {
        en: `MCP tool "${rawToolName}" on "${serverName}" was not statically declared in the pack manifest and requires approval.`,
        zh: `MCP 服务「${serverName}」暴露的「${rawToolName}」未在领域包清单中静态声明，按安全策略强制触发审批。`,
      },
    }
  }

  if (declared.readOnly !== true) {
    return {
      handled: true,
      decision: 'require_approval',
      reasonCode: 'write_or_side_effect_mcp_tool',
      packId,
      serverName,
      toolName,
      rawToolName,
      transport,
      endpointScope,
      provenance: DOMAIN_MCP_PROVENANCE_TAG,
      reason: `MCP tool "${toolName}" is declared readOnly: false; Runtime Host Approval required`,
      displayReason: {
        en: `MCP tool "${rawToolName}" on "${serverName}" is not read-only and requires approval.`,
        zh: `MCP 工具「${serverName}/${rawToolName}」声明为非只读操作，必须经运行时宿主审批。`,
      },
    }
  }

  return {
    handled: true,
    decision: 'auto_allow',
    reasonCode: 'declared_local_stdio_readonly',
    packId,
    serverName,
    toolName,
    rawToolName,
    transport,
    endpointScope,
    provenance: DOMAIN_MCP_PROVENANCE_TAG,
  }
}

async function atomicWriteJson0600(filePath, payload) {
  const parent = dirname(filePath)
  await mkdir(parent, { recursive: true, mode: 0o700 })
  const temp = join(parent, `.${randomUUID()}.tmp`)
  let handle
  try {
    handle = await open(temp, 'wx', 0o600)
    await handle.writeFile(Buffer.from(`${JSON.stringify(payload, null, 2)}\n`, 'utf8'))
    await handle.sync()
    await handle.close()
    handle = undefined
    await rename(temp, filePath)
  } finally {
    if (handle) await handle.close().catch(() => {})
    await unlink(temp).catch(() => {})
  }
}

/**
 * Append a strictly redacted audit record to an atomic `0o600` JSON file.
 * Whitelists only bounded metadata fields — never writes arguments, outputs, or secrets.
 */
export async function appendDomainPackMcpAuditEntry({
  auditFilePath,
  entry,
  maxEntries = DEFAULT_AUDIT_MAX_ENTRIES,
} = {}) {
  if (typeof auditFilePath !== 'string' || !auditFilePath.trim() || !isPlainObject(entry)) {
    return
  }
  const cleanPath = resolve(auditFilePath.trim())
  const redacted = {
    timestamp: typeof entry.timestamp === 'string' ? entry.timestamp : new Date().toISOString(),
    packId: typeof entry.packId === 'string' ? entry.packId : null,
    serverName: typeof entry.serverName === 'string' ? entry.serverName : null,
    toolName: typeof entry.toolName === 'string' ? entry.toolName : '',
    rawToolName: typeof entry.rawToolName === 'string' ? entry.rawToolName : null,
    transport: typeof entry.transport === 'string' ? entry.transport : null,
    endpointScope: typeof entry.endpointScope === 'string' ? entry.endpointScope : null,
    decision: entry.decision === 'auto_allow' ? 'auto_allow' : 'require_approval',
    reasonCode: typeof entry.reasonCode === 'string' ? entry.reasonCode : 'unknown',
    provenance: DOMAIN_MCP_PROVENANCE_TAG,
  }

  const prev = auditWriteQueues.get(cleanPath) ?? Promise.resolve()
  const next = prev.then(async () => {
    let entries = []
    if (existsSync(cleanPath)) {
      try {
        const lst = await lstat(cleanPath)
        if (!lst.isSymbolicLink() && lst.isFile()) {
          const parsed = JSON.parse(await readFile(cleanPath, 'utf8'))
          if (Array.isArray(parsed?.entries)) entries = parsed.entries
        }
      } catch {
        entries = []
      }
    }
    entries.push(redacted)
    if (entries.length > maxEntries) {
      entries = entries.slice(-maxEntries)
    }
    await atomicWriteJson0600(cleanPath, { schemaVersion: 1, entries })
  })
  auditWriteQueues.set(cleanPath, next.catch(() => {}))
  await next
}

/**
 * Register the unified fail-closed `tools/pre-execute` guard for all `mcp__*`
 * tool calls. Safe to mount on both root host and isolated preset scopes: each
 * `exec` object is evaluated and audited at most once.
 */
export function registerDomainPackMcpPreExecuteGuard(
  ctx,
  {
    getServers = getAllRegisteredDomainMcpServers,
    stateDir = null,
    auditFilePath = null,
    onDecision = null,
  } = {},
) {
  if (!ctx || typeof ctx.on !== 'function') return () => {}
  const resolvedAuditPath =
    (typeof auditFilePath === 'string' && auditFilePath.trim())
    || (typeof stateDir === 'string' && stateDir.trim()
      ? join(resolve(stateDir.trim()), 'domain-pack-mcp', 'audit.json')
      : null)

  return ctx.on('tools/pre-execute', async (exec, next) => {
    if (!exec || typeof exec.name !== 'string' || !exec.name.startsWith('mcp__')) {
      return next()
    }
    if (evaluatedPreExecuteCalls.has(exec)) {
      return next()
    }
    evaluatedPreExecuteCalls.add(exec)

    const servers = typeof getServers === 'function' ? (getServers() ?? []) : []
    const evaluation = evaluateMcpToolPreExecutePolicy(exec.name, servers)
    if (!evaluation.handled) {
      return next()
    }

    if (resolvedAuditPath) {
      await appendDomainPackMcpAuditEntry({
        auditFilePath: resolvedAuditPath,
        entry: {
          timestamp: new Date().toISOString(),
          packId: evaluation.packId,
          serverName: evaluation.serverName,
          toolName: evaluation.toolName,
          rawToolName: evaluation.rawToolName,
          transport: evaluation.transport,
          endpointScope: evaluation.endpointScope,
          decision: evaluation.decision,
          reasonCode: evaluation.reasonCode,
          provenance: evaluation.provenance,
        },
      }).catch(() => {})
    }

    if (typeof onDecision === 'function') {
      try {
        onDecision(evaluation)
      } catch { /* ignore observer error */ }
    }

    if (evaluation.decision === 'auto_allow') {
      return next()
    }

    return {
      kind: 'ask',
      reason: evaluation.reason,
      displayReason: evaluation.displayReason,
    }
  })
}

async function resolveDshMcpClientPlugin({ mcpClientPlugin, dshNodeModulesDir, baseUrl } = {}) {
  if (mcpClientPlugin) return mcpClientPlugin
  if (typeof dshNodeModulesDir === 'string' && dshNodeModulesDir.trim()) {
    const candidate = join(resolve(dshNodeModulesDir.trim()), '@deepseek-ai', 'dsh-mcp-client', 'lib', 'index.js')
    if (existsSync(candidate)) {
      return import(pathToFileURL(candidate).href)
    }
  }
  if (typeof process.env.PHYTORY_DSH_NODE_MODULES === 'string' && process.env.PHYTORY_DSH_NODE_MODULES.trim()) {
    const candidate = join(resolve(process.env.PHYTORY_DSH_NODE_MODULES.trim()), '@deepseek-ai', 'dsh-mcp-client', 'lib', 'index.js')
    if (existsSync(candidate)) {
      return import(pathToFileURL(candidate).href)
    }
  }
  if (typeof baseUrl === 'string' && baseUrl.startsWith('file:')) {
    try {
      const req = createRequire(baseUrl)
      return await import(pathToFileURL(req.resolve('@deepseek-ai/dsh-mcp-client')).href)
    } catch { /* fallback below */ }
  }
  return import('@deepseek-ai/dsh-mcp-client')
}

/**
 * Create a lightweight, boot-idle MCP lifecycle coordinator scoped strictly to
 * one Domain Mode `agentPreset` Cordis scope.
 *
 * - Zero processes spawned at boot (`activate()`).
 * - Lazily spawns enabled/authorized `mcpServers` via `@deepseek-ai/dsh-mcp-client`
 *   when the first active agent enters `presetId` (`agent/created` / `agent-preset/selected`).
 * - Keeps tool definitions constant while any agent remains active (KV Cache stable).
 * - Disposes all mounted MCP client forks & reaps child processes when zero active
 *   agents remain (`agent/disposed`, preset switch-away, or host/scope teardown).
 */
export function createDomainPresetMcpCoordinator(
  ctx,
  {
    packId,
    presetId,
    packVersionDir = null,
    servers = null,
    dshNodeModulesDir = null,
    nodeBin = process.execPath,
    pythonBin = null,
    mcpClientPlugin = null,
    failOnStartupError = false,
    reconnect = DEFAULT_MCP_RECONNECT,
  } = {},
) {
  const activeAgentIds = new Set()
  /** @type {Map<string, any>} */
  const mountedForks = new Map()
  let state = 'stopped'
  let disposed = false
  let lifecycleChain = Promise.resolve()

  function getServers() {
    if (Array.isArray(servers)) return servers
    if (presetId) return getRegisteredDomainMcpServersForPreset(presetId)
    return []
  }

  function resolvePackDirForServer(srv) {
    return srv?.packVersionDir || packVersionDir || null
  }

  function serialize(fn) {
    const run = lifecycleChain.then(() => fn())
    lifecycleChain = run.catch(() => {})
    return run
  }

  async function startLocked() {
    if (disposed || activeAgentIds.size === 0) return
    if (state === 'active') return

    const candidateServers = getServers().filter(
      (srv) => srv && srv.enabled !== false && srv.active !== false && (srv.endpointScope !== 'remote_https' || srv.remoteAuthorized === true),
    )
    if (candidateServers.length === 0) {
      state = 'stopped'
      return
    }

    state = 'starting'
    let pluginMod
    try {
      pluginMod = await resolveDshMcpClientPlugin({
        mcpClientPlugin,
        dshNodeModulesDir,
        baseUrl: ctx?.baseUrl,
      })
    } catch (error) {
      state = 'stopped'
      const logger = safeService(ctx, 'logger')
      const msg = `domain-pack-mcp(${packId}): failed to resolve @deepseek-ai/dsh-mcp-client: ${error instanceof Error ? error.message : String(error)}`
      if (typeof logger?.warn === 'function') logger.warn(msg)
      else console.warn(msg)
      return
    }

    const credentialsService = safeService(ctx, 'credentials') ?? safeService(ctx?.root, 'credentials') ?? null

    for (const srv of candidateServers) {
      if (disposed || activeAgentIds.size === 0) break
      if (mountedForks.has(srv.serverName)) continue
      try {
        const optionalCredentialEnv = await resolveServerOptionalCredentials({
          packId: srv.packId || packId,
          optionalCredentials: srv.optionalCredentials || [],
          credentialsService,
        })
        const mcpConfig = await buildMcpClientConfigForServer({
          packId: srv.packId || packId,
          packVersionDir: resolvePackDirForServer(srv),
          server: srv,
          optionalCredentialEnv,
          nodeBin,
          pythonBin,
          failOnStartupError,
          reconnect,
        })
        if (!mcpConfig) continue
        const fork = ctx.plugin(pluginMod, mcpConfig)
        mountedForks.set(srv.serverName, fork)
        await fork
      } catch (error) {
        const logger = safeService(ctx, 'logger')
        const msg = `domain-pack-mcp(${packId}/${srv.serverName}): startup failed: ${error instanceof Error ? error.message : String(error)}`
        if (typeof logger?.warn === 'function') logger.warn(msg)
        else console.warn(msg)
      }
    }

    if (disposed || activeAgentIds.size === 0) {
      await stopLocked()
      return
    }
    state = mountedForks.size > 0 ? 'active' : 'stopped'
  }

  async function stopLocked() {
    const entries = [...mountedForks.entries()]
    mountedForks.clear()
    await Promise.allSettled(
      entries.map(async ([, fork]) => {
        if (fork && typeof fork.dispose === 'function') {
          await fork.dispose()
        }
      }),
    )
    state = 'stopped'
  }

  async function onAgentEntered(agentId) {
    if (disposed || typeof agentId !== 'string' || !agentId.trim()) return
    activeAgentIds.add(agentId.trim())
    await serialize(() => startLocked())
  }

  async function onAgentLeft(agentId) {
    if (typeof agentId !== 'string' || !agentId.trim()) return
    activeAgentIds.delete(agentId.trim())
    if (activeAgentIds.size === 0) {
      await serialize(() => stopLocked())
    }
  }

  async function disposeAll() {
    disposed = true
    activeAgentIds.clear()
    await serialize(() => stopLocked())
  }

  function agentBelongsToPreset(agent) {
    if (!agent || !presetId) return true
    const agentPresets = safeService(ctx, 'agentPresets') ?? ctx?.root?.get?.('agentPresets')
    if (agentPresets && typeof agentPresets.composedPreset === 'function' && agent.ctx) {
      const composed = agentPresets.composedPreset(agent.ctx)
      if (composed !== undefined) return composed === presetId
    }
    return true
  }

  const listenerDisposers = []
  if (typeof ctx?.on === 'function') {
    listenerDisposers.push(
      ctx.on('agent/created', async (payload) => {
        const agent = payload?.agent
        if (!agent?.id || !agentBelongsToPreset(agent)) return
        await onAgentEntered(agent.id)
      }),
    )
    listenerDisposers.push(
      ctx.on('agent/disposed', async (payload) => {
        const agent = payload?.agent
        if (!agent?.id) return
        if (activeAgentIds.has(agent.id)) {
          await onAgentLeft(agent.id)
        }
      }),
    )
    const rootEventBus = typeof ctx?.root?.on === 'function' ? ctx.root : ctx
    listenerDisposers.push(
      rootEventBus.on('agent-preset/selected', async (sessionId, selectedPresetId) => {
        if (typeof sessionId !== 'string' || !sessionId.trim()) return
        if (selectedPresetId === presetId) {
          await onAgentEntered(sessionId)
        } else if (activeAgentIds.has(sessionId)) {
          await onAgentLeft(sessionId)
        }
      }),
    )
  }

  const coordinator = {
    packId,
    presetId,
    getServers,
    onAgentEntered,
    onAgentLeft,
    disposeAll,
    getStatus() {
      return {
        packId,
        presetId,
        state,
        activeAgentCount: activeAgentIds.size,
        mountedServers: [...mountedForks.keys()],
      }
    },
  }

  if (presetId) {
    presetCoordinators.set(presetId, coordinator)
  }

  if (typeof ctx?.effect === 'function') {
    ctx.effect(() => async () => {
      for (const off of listenerDisposers.splice(0).reverse()) {
        if (typeof off === 'function') off()
      }
      if (presetId && presetCoordinators.get(presetId) === coordinator) {
        presetCoordinators.delete(presetId)
      }
      await disposeAll()
    }, `domain-pack-mcp:${packId}`)
  }

  return coordinator
}

export function getDomainPresetMcpLifecycleStatus(presetId) {
  if (typeof presetId !== 'string' || !presetId.trim()) return null
  return presetCoordinators.get(presetId.trim())?.getStatus() ?? null
}
