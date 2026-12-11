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
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  DOMAIN_MCP_PROVENANCE_TAG,
  DOMAIN_MCP_SERVER_NAME_RE,
  DOMAIN_PACK_PYTHON_ENTRY_BOOTSTRAP,
  buildDomainPackCredentialRef,
  formatMcpPublicToolName,
  isForbiddenOptionalCredentialEnvVar,
} from '../../packages/workbench-protocols/src/domain-mode-contract.mjs'
import {
  SYMLINK_POLICIES,
  resolveConfinedPath,
} from '../../packages/workbench-protocols/src/hardened-local-fs.mjs'
import {
  PYTHON_BUNDLED_FLAGS,
  PYTHON_SUBPROCESS_ENV_DEFAULTS,
  locateDshNodeModules,
  resolveManagedPythonBin,
  resolveNodeBinary,
} from '../../packages/workbench-protocols/src/host-runtime-env.mjs'
import { resolveDomainPackHostRuntime } from './domain-pack-runtime.mjs'
import { isPlainObject, safeService } from './host-utils.mjs'
import { appendBoundedRedactedJsonAuditEntry } from './redacted-audit-store.mjs'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

const MCP_PUBLIC_TOOL_RE = /^mcp__([A-Za-z0-9_-]{1,32})__(.+)$/
const DEFAULT_AUDIT_MAX_ENTRIES = 500
const DEFAULT_SELECTED_HOLD_TTL_MS = 60_000
const DEFAULT_MCP_RECONNECT = Object.freeze({
  enabled: true,
  initialDelayMs: 500,
  maxDelayMs: 10_000,
  maxAttempts: 3,
})

export const PYTHON_MCP_ENTRY_BOOTSTRAP = DOMAIN_PACK_PYTHON_ENTRY_BOOTSTRAP

const evaluatedPreExecuteCalls = new WeakSet()
const scopePresetByCtx = new WeakMap()
const presetCoordinators = new Map()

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

  const resolved = await resolveConfinedPath({
    rootDir: packVersionDir,
    relativePath: cleanRel,
    symlinkPolicy: SYMLINK_POLICIES.REJECT_ALL,
    expect: 'file',
  })
  if (!resolved.ok) {
    if (resolved.reason === 'unsafe_root' || resolved.reason === 'root_not_found') {
      throw new Error('packVersionDir must be a non-symlink directory')
    }
    if (resolved.reason === 'symlink' || resolved.reason === 'not_file' || resolved.reason === 'not_directory') {
      throw new Error(`MCP entry must be a regular non-symlink file: ${cleanRel}`)
    }
    throw new Error(`MCP entry escapes or is missing inside packVersionDir: ${cleanRel}`)
  }

  return { realPackDir: resolved.rootReal, realEntry: resolved.targetReal }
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
      command: resolveNodeBinary({ explicitBin: nodeBin, env: baseEnv }),
      args: [realEntry, ...userArgs],
      env: nodeEnv,
      cwd: realPackDir,
    }
  }

  const resolvedPython = resolveManagedPythonBin({
    explicitBin: pythonBin,
    repoRoot: REPO_ROOT,
    env: baseEnv,
  })

  const pyEnv = {
    ...sharedEnv,
    ...PYTHON_SUBPROCESS_ENV_DEFAULTS,
    ...safeOptionalEnv,
  }

  return {
    ...common,
    transport: 'stdio',
    command: resolvedPython,
    args: [...PYTHON_BUNDLED_FLAGS, '-c', PYTHON_MCP_ENTRY_BOOTSTRAP, realPackDir, realEntry, ...userArgs],
    env: pyEnv,
    cwd: realPackDir,
  }
}

/**
 * Fail-closed read/write pre-execute approval policy for all `mcp__*` tool calls
 * (ADR-0019). Silent allow ONLY when:
 *   (a) tool belongs to a registered, enabled & active bundled local `stdio` MCP server, AND
 *   (b) when `activePresetId` is supplied, the server's `presetId` matches `activePresetId`
 *       (or `server.presetId == null` for a non-domainMode global pack), AND
 *   (c) server declares `readOnly === true`, AND
 *   (d) exact tool name statically exists in `declaredTools` with `readOnly === true`.
 */
export function evaluateMcpToolPreExecutePolicy(toolName, servers = [], options = {}) {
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
  const hasPresetContext = isPlainObject(options) && Object.hasOwn(options, 'activePresetId') && options.activePresetId !== undefined
  const activePresetId = hasPresetContext
    ? (typeof options.activePresetId === 'string' && options.activePresetId.trim() ? options.activePresetId.trim() : null)
    : undefined

  const candidates = list.filter((item) => isPlainObject(item) && item.serverName === serverName)
  let server = null
  if (hasPresetContext) {
    server = candidates.find((item) => {
      const ownerPreset = typeof item.presetId === 'string' && item.presetId.trim() ? item.presetId.trim() : null
      return ownerPreset === null || (activePresetId !== null && ownerPreset === activePresetId)
    }) ?? null
    if (!server && candidates.length > 0) {
      const foreign = candidates[0]
      const foreignPackId = typeof foreign.packId === 'string' ? foreign.packId : null
      const foreignTransport = typeof foreign.transport === 'string' ? foreign.transport : null
      const foreignEndpointScope = typeof foreign.endpointScope === 'string'
        ? foreign.endpointScope
        : (foreignTransport === 'stdio' ? 'local_stdio' : 'remote_https')
      return {
        handled: true,
        decision: 'require_approval',
        reasonCode: 'mcp_preset_scope_mismatch',
        packId: foreignPackId,
        serverName,
        toolName,
        rawToolName,
        transport: foreignTransport,
        endpointScope: foreignEndpointScope,
        provenance: DOMAIN_MCP_PROVENANCE_TAG,
        reason: `MCP server "${serverName}" is scoped to preset "${String(foreign.presetId)}", not active preset "${String(activePresetId ?? 'unknown')}"; approval required`,
        displayReason: {
          en: `MCP server "${serverName}" belongs to a different Domain Mode preset and requires approval in this session.`,
          zh: `MCP 服务「${serverName}」属于其他领域模式预设，在当前会话中调用「${rawToolName}」需经审批。`,
        },
      }
    }
  } else {
    server = candidates[0] ?? null
  }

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

  if (server.enabled === false || server.active === false) {
    return {
      handled: true,
      decision: 'require_approval',
      reasonCode: 'mcp_server_disabled',
      packId,
      serverName,
      toolName,
      rawToolName,
      transport,
      endpointScope,
      provenance: DOMAIN_MCP_PROVENANCE_TAG,
      reason: `MCP server "${serverName}" is disabled or inactive; approval required for "${rawToolName}"`,
      displayReason: {
        en: `MCP server "${serverName}" is disabled or inactive; approval required before executing "${rawToolName}".`,
        zh: `MCP 服务「${serverName}」当前处于停用或未激活状态，调用「${rawToolName}」必须经审批。`,
      },
    }
  }

  if (endpointScope === 'remote_https') {
    const unauthorized = server.remoteAuthorized !== true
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
      reason: unauthorized
        ? `Remote HTTPS MCP tool "${toolName}" is not authorized and always requires Runtime Host Approval`
        : `Remote HTTPS MCP tool "${toolName}" always requires Runtime Host Approval`,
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

/**
 * Append a strictly redacted audit record to an atomic `0o600` JSON file.
 * Whitelists only bounded metadata fields — never writes arguments, outputs, or secrets.
 */
export async function appendDomainPackMcpAuditEntry({
  auditFilePath,
  entry,
  maxEntries = DEFAULT_AUDIT_MAX_ENTRIES,
} = {}) {
  await appendBoundedRedactedJsonAuditEntry({
    filePath: auditFilePath,
    entry,
    maxEntries,
    schemaVersion: 1,
    sanitizeEntry: (raw) => ({
      timestamp: typeof raw.timestamp === 'string' ? raw.timestamp : new Date().toISOString(),
      packId: typeof raw.packId === 'string' ? raw.packId : null,
      serverName: typeof raw.serverName === 'string' ? raw.serverName : null,
      toolName: typeof raw.toolName === 'string' ? raw.toolName : '',
      rawToolName: typeof raw.rawToolName === 'string' ? raw.rawToolName : null,
      transport: typeof raw.transport === 'string' ? raw.transport : null,
      endpointScope: typeof raw.endpointScope === 'string' ? raw.endpointScope : null,
      decision: raw.decision === 'auto_allow' ? 'auto_allow' : 'require_approval',
      reasonCode: typeof raw.reasonCode === 'string' ? raw.reasonCode : 'unknown',
      provenance: DOMAIN_MCP_PROVENANCE_TAG,
    }),
  })
}

function resolveActivePresetForExec(ctx, exec) {
  const agent = exec?.agent
  if (!agent || typeof agent !== 'object') return null
  if (typeof agent.agentPreset === 'string' && agent.agentPreset.trim()) {
    return agent.agentPreset.trim()
  }
  const agentPresets = safeService(ctx, 'agentPresets') ?? safeService(ctx?.root, 'agentPresets')
  if (agentPresets && typeof agentPresets.composedPreset === 'function' && agent.ctx) {
    const composed = agentPresets.composedPreset(agent.ctx)
    if (typeof composed === 'string' && composed.trim()) return composed.trim()
  }
  const sessionProjections = safeService(ctx, 'sessionProjections') ?? safeService(ctx?.root, 'sessionProjections')
  if (sessionProjections && typeof sessionProjections.stateOf === 'function' && agent.session) {
    const projected = sessionProjections.stateOf(agent.session, 'agentPreset')
    if (typeof projected === 'string' && projected.trim()) return projected.trim()
  }
  return null
}

/**
 * Register the unified fail-closed `tools/pre-execute` guard for all `mcp__*`
 * tool calls. Safe to mount on both root host and isolated preset scopes:
 * - Scoped preset guards (`presetId` supplied or inferred from `ctx`) register
 *   with `{ prepend: true }` and evaluate strictly against their preset scope.
 * - Root catch-all guard delegates `await next()` first so scoped preset guards
 *   always run with authoritative preset context, and only evaluates calls not
 *   handled by any scoped guard using `resolveActivePresetForExec(ctx, exec)`
 *   (failing closed whenever a domain-mode server does not match the active preset).
 */
export function registerDomainPackMcpPreExecuteGuard(
  ctx,
  {
    domainRuntime = null,
    getServers = null,
    presetId = null,
    stateDir = null,
    auditFilePath = null,
    onDecision = null,
  } = {},
) {
  if (!ctx || typeof ctx.on !== 'function') return () => {}
  const runtime = resolveDomainPackHostRuntime({ domainRuntime, ctx })
  const resolvedAuditPath =
    (typeof auditFilePath === 'string' && auditFilePath.trim())
    || (typeof stateDir === 'string' && stateDir.trim()
      ? join(resolve(stateDir.trim()), 'domain-pack-mcp', 'audit.json')
      : null)

  const explicitPresetId = typeof presetId === 'string' && presetId.trim() ? presetId.trim() : null
  const inferredPresetId = explicitPresetId ?? (typeof ctx === 'object' && ctx !== null ? (scopePresetByCtx.get(ctx) ?? null) : null)
  const isScopedGuard = inferredPresetId !== null
  const resolveServers = typeof getServers === 'function'
    ? getServers
    : () => {
        if (!runtime) return []
        return isScopedGuard
          ? runtime.getMcpServersForPreset(inferredPresetId)
          : runtime.getAllMcpServers()
      }

  const evaluateAndAudit = async (exec) => {
    evaluatedPreExecuteCalls.add(exec)
    const activePresetId = isScopedGuard
      ? inferredPresetId
      : resolveActivePresetForExec(ctx, exec)
    const servers = resolveServers() ?? []
    const evaluation = evaluateMcpToolPreExecutePolicy(exec.name, servers, { activePresetId })
    if (!evaluation.handled) {
      return null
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
    return evaluation
  }

  const handler = async (exec, next) => {
    if (!exec || typeof exec.name !== 'string' || !exec.name.startsWith('mcp__')) {
      return next()
    }
    if (isScopedGuard) {
      if (evaluatedPreExecuteCalls.has(exec)) {
        return next()
      }
      const evaluation = await evaluateAndAudit(exec)
      if (!evaluation || evaluation.decision === 'auto_allow') {
        return next()
      }
      return {
        kind: 'ask',
        reason: evaluation.reason,
        displayReason: evaluation.displayReason,
      }
    }

    // Root fallback guard: let any scoped preset guard run inside `next()` first so
    // root never preempts preset-scoped policy or steals `evaluatedPreExecuteCalls`.
    const downstream = await next()
    if (evaluatedPreExecuteCalls.has(exec)) {
      return downstream
    }
    const evaluation = await evaluateAndAudit(exec)
    if (!evaluation || evaluation.decision === 'auto_allow') {
      return downstream
    }
    if (downstream?.kind === 'deny') {
      return downstream
    }
    return {
      kind: 'ask',
      reason: evaluation.reason,
      displayReason: evaluation.displayReason,
    }
  }

  return isScopedGuard
    ? ctx.on('tools/pre-execute', handler, { prepend: true })
    : ctx.on('tools/pre-execute', handler)
}

async function resolveDshMcpClientPlugin({ mcpClientPlugin, dshNodeModulesDir, baseUrl } = {}) {
  if (mcpClientPlugin) return mcpClientPlugin
  const mcpClientSubpath = join('@deepseek-ai', 'dsh-mcp-client', 'lib', 'index.js')
  const located = locateDshNodeModules({
    explicitDir: dshNodeModulesDir,
    repoRoot: REPO_ROOT,
    homeDir: homedir(),
    includeNpxCache: true,
    requirePackageMarker: false,
    verifyExplicitEnv: false,
    requiredSubpath: mcpClientSubpath,
  })
  if (located) {
    return import(pathToFileURL(join(located, mcpClientSubpath)).href)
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
    domainRuntime = null,
    packVersionDir = null,
    servers = null,
    dshNodeModulesDir = null,
    nodeBin = process.execPath,
    pythonBin = null,
    mcpClientPlugin = null,
    failOnStartupError = false,
    reconnect = DEFAULT_MCP_RECONNECT,
    selectedHoldTtlMs = DEFAULT_SELECTED_HOLD_TTL_MS,
  } = {},
) {
  const runtime = resolveDomainPackHostRuntime({ domainRuntime, ctx })
  const activeAgentIds = new Set()
  const realLiveAgentIds = new Set()
  /** @type {Map<string, ReturnType<typeof setTimeout>>} */
  const selectedPrewarmTimers = new Map()
  /** @type {Map<string, any>} */
  const mountedForks = new Map()
  const boundedSelectedHoldTtlMs =
    typeof selectedHoldTtlMs === 'number' && Number.isFinite(selectedHoldTtlMs) && selectedHoldTtlMs > 0
      ? Math.floor(selectedHoldTtlMs)
      : DEFAULT_SELECTED_HOLD_TTL_MS
  let state = 'stopped'
  let disposed = false
  let lifecycleChain = Promise.resolve()

  function clearSelectedPrewarmTimer(id) {
    const timer = selectedPrewarmTimers.get(id)
    if (timer !== undefined) {
      clearTimeout(timer)
      selectedPrewarmTimers.delete(id)
    }
  }

  function clearAllSelectedPrewarmTimers() {
    for (const timer of selectedPrewarmTimers.values()) {
      clearTimeout(timer)
    }
    selectedPrewarmTimers.clear()
  }

  function getServers() {
    if (Array.isArray(servers)) return servers
    if (presetId && runtime) return runtime.getMcpServersForPreset(presetId)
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
      let fork = null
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
        fork = ctx.plugin(pluginMod, mcpConfig)
        mountedForks.set(srv.serverName, fork)
        await fork
      } catch (error) {
        if (fork) {
          if (mountedForks.get(srv.serverName) === fork) {
            mountedForks.delete(srv.serverName)
          }
          if (typeof fork.dispose === 'function') {
            await Promise.resolve(fork.dispose()).catch(() => {})
          }
        }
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
    const cleanId = agentId.trim()
    clearSelectedPrewarmTimer(cleanId)
    realLiveAgentIds.delete(cleanId)
    activeAgentIds.delete(cleanId)
    if (activeAgentIds.size === 0) {
      await serialize(() => stopLocked())
    }
  }

  async function disposeAll() {
    disposed = true
    clearAllSelectedPrewarmTimers()
    realLiveAgentIds.clear()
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
        const cleanId = String(agent.id).trim()
        if (!cleanId) return
        clearSelectedPrewarmTimer(cleanId)
        realLiveAgentIds.add(cleanId)
        await onAgentEntered(cleanId)
      }),
    )
    listenerDisposers.push(
      ctx.on('agent/disposed', async (payload) => {
        const agent = payload?.agent
        if (!agent?.id) return
        const cleanId = String(agent.id).trim()
        if (activeAgentIds.has(cleanId) || realLiveAgentIds.has(cleanId)) {
          await onAgentLeft(cleanId)
        }
      }),
    )
    const rootEventBus = typeof ctx?.root?.on === 'function' ? ctx.root : ctx
    listenerDisposers.push(
      rootEventBus.on('agent-preset/selected', async (sessionId, selectedPresetId) => {
        if (typeof sessionId !== 'string' || !sessionId.trim()) return
        const cleanId = sessionId.trim()
        if (selectedPresetId === presetId) {
          await onAgentEntered(cleanId)
          // Blank-session preset selection pre-warms MCP with a bounded idle hold
          // so abandoned blank sessions never retain `activeAgentIds` permanently.
          if (!disposed && !realLiveAgentIds.has(cleanId)) {
            clearSelectedPrewarmTimer(cleanId)
            const timer = setTimeout(() => {
              selectedPrewarmTimers.delete(cleanId)
              if (!disposed && !realLiveAgentIds.has(cleanId) && activeAgentIds.has(cleanId)) {
                void onAgentLeft(cleanId)
              }
            }, boundedSelectedHoldTtlMs)
            timer.unref?.()
            selectedPrewarmTimers.set(cleanId, timer)
          }
        } else if (activeAgentIds.has(cleanId)) {
          await onAgentLeft(cleanId)
        }
      }),
    )
    for (const closeEvent of ['session/closed', 'session/disposed']) {
      listenerDisposers.push(
        rootEventBus.on(closeEvent, async (payload) => {
          const sid = typeof payload === 'string'
            ? payload.trim()
            : (typeof payload?.sessionId === 'string'
              ? payload.sessionId.trim()
              : (typeof payload?.session?.id === 'string' ? payload.session.id.trim() : ''))
          if (sid && activeAgentIds.has(sid)) {
            await onAgentLeft(sid)
          }
        }),
      )
    }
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
    if (ctx && typeof ctx === 'object') {
      scopePresetByCtx.set(ctx, presetId)
    }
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
