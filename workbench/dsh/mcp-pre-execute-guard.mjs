/**
 * Fail-closed `tools/pre-execute` approval guard and `0o600` redacted JSON audit
 * logger for native `dsh-mcp-client` (`mcp__<server>__<tool>`) calls (ADR-0019 / ADR-0034).
 *
 * Silent auto-allow occurs ONLY when:
 *   (a) tool matches `mcp__<server>__<tool>` and belongs to a registered, enabled, active
 *       local `stdio` MCP server (`transport === 'stdio'` and `endpointScope === 'local_stdio'`),
 *   (b) when `activePresetId` is supplied and `server.presetId` is scoped, `server.presetId`
 *       matches `activePresetId`,
 *   (c) server declares `readOnly === true`, AND
 *   (d) exact tool name statically exists in `server.declaredTools` with `readOnly === true`.
 *
 * Every other `mcp__*` invocation fails closed to Runtime Host Approval (`kind: 'ask'`)
 * while preserving downstream `kind: 'deny'` verdicts.
 */
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import {
  HardenedLocalFsError,
  assertNoSymlinkFileTarget,
  atomicWriteFile,
  createSerialPathLock,
} from '../../packages/workbench-protocols/src/hardened-local-fs.mjs'
import { isPlainObject, safeService } from './host-utils.mjs'

export const MCP_PUBLIC_TOOL_RE = /^mcp__([A-Za-z0-9_-]{1,32})__(.+)$/
export const MCP_PROVENANCE_TAG = 'native-mcp'

const DEFAULT_AUDIT_MAX_ENTRIES = 500
const evaluatedPreExecuteCalls = new WeakSet()
const mcpAuditPathLock = createSerialPathLock({ normalizeAsPath: true })

function toPositiveAuditMaxEntries(value, fallback = DEFAULT_AUDIT_MAX_ENTRIES, max = 10_000) {
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed <= 0) return fallback
  return Math.min(parsed, max)
}

function mapAuditFsError(error) {
  if (error instanceof HardenedLocalFsError) {
    if (error.reason === 'symlink_parent' || error.reason === 'unsafe_parent') {
      return new Error('unsafe audit directory')
    }
    return new Error('unsafe audit file')
  }
  return error
}

async function appendBoundedRedactedJsonAuditEntry({
  filePath,
  entry,
  maxEntries = DEFAULT_AUDIT_MAX_ENTRIES,
  schemaVersion = 1,
  sanitizeEntry = null,
} = {}) {
  if (typeof filePath !== 'string' || !filePath.trim() || !isPlainObject(entry)) {
    return null
  }
  const cleanPath = resolve(filePath.trim())
  const boundedMax = toPositiveAuditMaxEntries(maxEntries, DEFAULT_AUDIT_MAX_ENTRIES, 10_000)
  const redacted = typeof sanitizeEntry === 'function' ? sanitizeEntry(entry) : { ...entry }

  await mcpAuditPathLock.withLock(cleanPath, async () => {
    try {
      await assertNoSymlinkFileTarget(cleanPath)
    } catch (error) {
      throw mapAuditFsError(error)
    }
    let entries = []
    try {
      const raw = await readFile(cleanPath, 'utf8')
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed?.entries)) entries = parsed.entries
    } catch (err) {
      if (err?.code !== 'ENOENT') {
        entries = []
      }
    }
    entries.push(redacted)
    if (entries.length > boundedMax) {
      entries = entries.slice(-boundedMax)
    }
    try {
      await atomicWriteFile({
        filePath: cleanPath,
        content: `${JSON.stringify({ schemaVersion, entries }, null, 2)}\n`,
        mode: 0o600,
        dirMode: 0o700,
      })
    } catch (error) {
      throw mapAuditFsError(error)
    }
  })
  return redacted
}

export function formatMcpPublicToolName(serverName, rawToolName) {
  return `mcp__${serverName}__${rawToolName}`
}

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
      serverName: null,
      toolName,
      rawToolName: null,
      transport: null,
      endpointScope: null,
      provenance: MCP_PROVENANCE_TAG,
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
      const foreignTransport = typeof foreign.transport === 'string' ? foreign.transport : null
      const foreignEndpointScope = typeof foreign.endpointScope === 'string'
        ? foreign.endpointScope
        : (foreignTransport === 'stdio' ? 'local_stdio' : 'remote_https')
      return {
        handled: true,
        decision: 'require_approval',
        reasonCode: 'mcp_preset_scope_mismatch',
        serverName,
        toolName,
        rawToolName,
        transport: foreignTransport,
        endpointScope: foreignEndpointScope,
        provenance: MCP_PROVENANCE_TAG,
        reason: `MCP server "${serverName}" is scoped to preset "${String(foreign.presetId)}", not active preset "${String(activePresetId ?? 'unknown')}"; approval required`,
        displayReason: {
          en: `MCP server "${serverName}" belongs to a different execution preset and requires approval in this session.`,
          zh: `MCP 服务「${serverName}」属于其他执行预设，在当前会话中调用「${rawToolName}」需经审批。`,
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
      serverName,
      toolName,
      rawToolName,
      transport: null,
      endpointScope: null,
      provenance: MCP_PROVENANCE_TAG,
      reason: `MCP server "${serverName}" is not registered in the verified read-only MCP roster; approval required`,
      displayReason: {
        en: `External MCP server "${serverName}" is not a verified read-only local server; approval required for "${rawToolName}".`,
        zh: `外部 MCP 服务「${serverName}」未登记为已核验只读本地服务，调用「${rawToolName}」需经审批。`,
      },
    }
  }

  const transport = typeof server.transport === 'string' ? server.transport : null
  const endpointScope = typeof server.endpointScope === 'string'
    ? server.endpointScope
    : (transport === 'stdio' ? 'local_stdio' : 'remote_https')

  if (server.enabled === false || server.active === false) {
    return {
      handled: true,
      decision: 'require_approval',
      reasonCode: 'mcp_server_disabled',
      serverName,
      toolName,
      rawToolName,
      transport,
      endpointScope,
      provenance: MCP_PROVENANCE_TAG,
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
      serverName,
      toolName,
      rawToolName,
      transport,
      endpointScope,
      provenance: MCP_PROVENANCE_TAG,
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
      serverName,
      toolName,
      rawToolName,
      transport,
      endpointScope,
      provenance: MCP_PROVENANCE_TAG,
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
      serverName,
      toolName,
      rawToolName,
      transport,
      endpointScope,
      provenance: MCP_PROVENANCE_TAG,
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
      isPlainObject(t)
      && typeof t.name === 'string'
      && t.name === rawToolName
      && formatMcpPublicToolName(serverName, t.name) === toolName,
  ) ?? null

  if (!declared) {
    return {
      handled: true,
      decision: 'require_approval',
      reasonCode: 'undeclared_mcp_tool',
      serverName,
      toolName,
      rawToolName,
      transport,
      endpointScope,
      provenance: MCP_PROVENANCE_TAG,
      reason: `MCP tool "${toolName}" is not statically declared in mcpServers[${serverName}].declaredTools; fail-closed approval required`,
      displayReason: {
        en: `MCP tool "${rawToolName}" on "${serverName}" was not statically declared as read-only and requires approval.`,
        zh: `MCP 服务「${serverName}」暴露的「${rawToolName}」未静态声明为只读工具，按安全策略强制触发审批。`,
      },
    }
  }

  if (declared.readOnly !== true) {
    return {
      handled: true,
      decision: 'require_approval',
      reasonCode: 'write_or_side_effect_mcp_tool',
      serverName,
      toolName,
      rawToolName,
      transport,
      endpointScope,
      provenance: MCP_PROVENANCE_TAG,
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
    serverName,
    toolName,
    rawToolName,
    transport,
    endpointScope,
    provenance: MCP_PROVENANCE_TAG,
  }
}

/**
 * Append a strictly redacted audit record to an atomic `0o600` JSON file.
 * Whitelists only bounded metadata fields — never writes arguments, outputs, or secrets.
 */
export async function appendMcpPreExecuteAuditEntry({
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
      serverName: typeof raw.serverName === 'string' ? raw.serverName : null,
      toolName: typeof raw.toolName === 'string' ? raw.toolName : '',
      rawToolName: typeof raw.rawToolName === 'string' ? raw.rawToolName : null,
      transport: typeof raw.transport === 'string' ? raw.transport : null,
      endpointScope: typeof raw.endpointScope === 'string' ? raw.endpointScope : null,
      decision: raw.decision === 'auto_allow' ? 'auto_allow' : 'require_approval',
      reasonCode: typeof raw.reasonCode === 'string' ? raw.reasonCode : 'unknown',
      provenance: MCP_PROVENANCE_TAG,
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
 * tool calls on root host or isolated preset scopes.
 */
export function registerMcpPreExecuteGuard(
  ctx,
  {
    getServers = null,
    servers = null,
    presetId = null,
    stateDir = null,
    auditFilePath = null,
    onDecision = null,
  } = {},
) {
  if (!ctx || typeof ctx.on !== 'function') return () => {}
  const resolvedAuditPath =
    (typeof auditFilePath === 'string' && auditFilePath.trim())
    || (typeof stateDir === 'string' && stateDir.trim()
      ? join(resolve(stateDir.trim()), 'mcp-guard', 'audit.json')
      : null)

  const explicitPresetId = typeof presetId === 'string' && presetId.trim() ? presetId.trim() : null
  const isScopedGuard = explicitPresetId !== null
  const resolveServers = typeof getServers === 'function'
    ? getServers
    : () => (Array.isArray(servers) ? servers : [])

  const evaluateAndAudit = async (exec) => {
    evaluatedPreExecuteCalls.add(exec)
    const activePresetId = isScopedGuard
      ? explicitPresetId
      : resolveActivePresetForExec(ctx, exec)
    const serverList = resolveServers() ?? []
    const evaluation = evaluateMcpToolPreExecutePolicy(
      exec.name,
      serverList,
      activePresetId !== null ? { activePresetId } : {},
    )
    if (!evaluation.handled) {
      return null
    }

    if (resolvedAuditPath) {
      await appendMcpPreExecuteAuditEntry({
        auditFilePath: resolvedAuditPath,
        entry: {
          timestamp: new Date().toISOString(),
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
