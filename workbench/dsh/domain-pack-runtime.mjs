/**
 * Unified Host Domain Pack Runtime (ADR-0008 / ADR-0016 / ADR-0017 / ADR-0018 / ADR-0019).
 *
 * Single deep module instantiated once per host via `createDomainPackHostRuntime(config)`
 * and passed explicitly to host consumers (`skills.mjs`, `dynamic-skill-mounting.mjs`,
 * `workspace-reports.mjs`, `domain-pack-mcp.mjs`, `stage-action-tool.mjs`,
 * `workflow-hooks.mjs`, and `domain-mode-scope-plugin.mjs`):
 *
 *   - Single-pass Domain Pack catalog loading & validation (`reportPresets`,
 *     `stageActions`, `stageViews`, `workflowHooks`, `skills`, `quickTasks`,
 *     `mcpServers`, `domainMode`, and static `capabilities`).
 *   - Sidecar endpoint tracking across all 5 `DESKTOP_SIDECAR_STATUSES` (retaining
 *     `{ packId, baseUrl: null, status, updatedAt }` on `baseUrl: null`), Dataset
 *     Binding tracking, and official read-only `ctx.provide('phytorySidecars', ...)`
 *     Cordis service registration (`getEndpoint`, `getBindings`, `onChanged`).
 *   - One narrow process-level sidecar IPC bridge strictly for `apps/desktop/src/host-entry.mjs`.
 *   - Zero-copy `domain-packs` SkillProvider, Domain Mode `agentPreset` registration,
 *     and single canonical `GET /thoughtdag/api/workbench/extensions` +
 *     `GET /thoughtdag/domain-packs/<packId>/extension.mjs` routes.
 *   - Canonical host helpers: `detectGitWorkspaceSignals`, `resolveWorkspaceCwd`,
 *     and `resolvePackBindingsGetter`.
 */
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { lstat, readFile, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  CONFINED_ASSET_DISABLED_PACK_STATUSES,
  CONFINED_ASSET_ROUTE_CONTRACT_VERSION,
  buildConfinedAssetErrorResponse,
  createConfinedAssetResolver,
} from '../../packages/workbench-protocols/src/confined-asset-resolver.mjs'
import { DESKTOP_SIDECAR_STATUSES } from '../../packages/workbench-protocols/src/desktop-ipc-contract.mjs'
import {
  SYMLINK_POLICIES,
  readConfinedFile,
  resolveConfinedPath,
} from '../../packages/workbench-protocols/src/hardened-local-fs.mjs'
import {
  DOMAIN_INDEX_MAX_BYTES,
  DOMAIN_SKILL_MAX_ROUTE_SUMMARY_CHARS,
  computeDomainModeStaticCapabilities,
  evaluateSkillDatasetReadiness,
  validateDomainModeConfig,
  validateDomainPackQuickTasksIndex,
  validateDomainPackSkillsIndex,
} from '../../packages/workbench-protocols/src/domain-mode-contract.mjs'
import { parseMarkdownFrontmatter } from '../../packages/workbench-protocols/src/frontmatter.mjs'
import { validateWorkflowHooks } from '../../packages/workbench-protocols/src/workflow-hooks-contract.mjs'
import {
  validateDomainReportPreset,
  validateDomainStageActionDef,
  validateStageViewDef,
} from '../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs'
import {
  HostRouteError,
  assertTrustedRequestHost,
  failHostRoute as fail,
  fence,
  isPlainObject,
  normalizeMountPrefix,
  safeService,
  sendJson as send,
  trustedHostSet,
} from './host-utils.mjs'
import { createWorkflowHooksRegistry } from './workflow-hooks.mjs'

export const DOMAIN_PACK_SKILL_PROVIDER_NAME = 'domain-packs'
/** Matches `@deepseek-ai/dsh-skill` BUNDLED_SKILL_RANK so workspace `.dsh/skills/` (rank 100) overrides pack skills. */
export const DOMAIN_PACK_SKILL_RANK = 600
export { CONFINED_ASSET_ROUTE_CONTRACT_VERSION, DESKTOP_SIDECAR_STATUSES }

const DISABLED_PACK_STATUS_SET = new Set(CONFINED_ASSET_DISABLED_PACK_STATUSES)

const __dirname = dirname(fileURLToPath(import.meta.url))
const SCOPE_PLUGIN_URL = pathToFileURL(join(__dirname, 'domain-mode-scope-plugin.mjs')).href

const PACK_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/
const SAFE_RELATIVE_URL_RE = /^\/(?!\/)/
const BUILTIN_PRESET_IDS = new Set(['standard', 'ptc', 'minimal', 'cordis'])
const ALLOWED_EXTENSIONS_QUERY_KEYS = new Set(['presetId'])
const BASE_PRESET_WAIT_TIMEOUT_MS = 500
const BASE_PRESET_POLL_INTERVAL_MS = 10

// --- Module-private runtime lookup for Cordis preset scopes (YAML-safe `runtimeId` / `ctx.root`) ---

const activeRuntimesById = new Map()
const activeRuntimesByRootCtx = new WeakMap()

function safeReadRootCtx(ctx) {
  if (!ctx || typeof ctx !== 'object') return null
  try {
    const root = ctx.root
    return root && typeof root === 'object' ? root : null
  } catch {
    return null
  }
}

export function resolveDomainPackHostRuntime({ domainRuntime = null, runtimeId = null, ctx = null } = {}) {
  if (domainRuntime && typeof domainRuntime === 'object') return domainRuntime
  if (typeof runtimeId === 'string' && runtimeId.trim()) {
    const byId = activeRuntimesById.get(runtimeId.trim())
    if (byId) return byId
  }
  if (ctx && typeof ctx === 'object') {
    const direct = activeRuntimesByRootCtx.get(ctx)
    if (direct) return direct
    const rootCtx = safeReadRootCtx(ctx)
    if (rootCtx) {
      const viaRoot = activeRuntimesByRootCtx.get(rootCtx)
      if (viaRoot) return viaRoot
    }
  }
  return null
}

// --- Narrow process-level sidecar IPC bridge strictly for `apps/desktop/src/host-entry.mjs` ---

const HOST_SIDECAR_BRIDGE_SYMBOL = Symbol.for('phytory.hostSidecarIpcBridge')

function getHostSidecarIpcBridge() {
  if (!globalThis[HOST_SIDECAR_BRIDGE_SYMBOL]) {
    globalThis[HOST_SIDECAR_BRIDGE_SYMBOL] = {
      latestByPack: new Map(),
      attachedRuntimes: new Set(),
    }
  }
  return globalThis[HOST_SIDECAR_BRIDGE_SYMBOL]
}

function normalizeSidecarEndpointRecord({
  packId,
  baseUrl = null,
  status = undefined,
  updatedAt = new Date().toISOString(),
} = {}) {
  if (typeof packId !== 'string' || !packId.trim()) {
    throw new TypeError('packId must be a non-empty string')
  }
  const cleanId = packId.trim()
  const cleanUrl = typeof baseUrl === 'string' && baseUrl.trim() ? baseUrl.trim() : null
  const cleanStatus = typeof status === 'string' && status.trim()
    ? status.trim()
    : (cleanUrl ? 'ready' : 'stopped')
  return {
    packId: cleanId,
    baseUrl: cleanUrl,
    status: cleanStatus,
    updatedAt: typeof updatedAt === 'string' ? updatedAt : new Date().toISOString(),
  }
}

/**
 * Narrow process-level IPC entry strictly for `apps/desktop/src/host-entry.mjs`
 * (`sidecar-endpoint-update` -> active DomainPackHostRuntime). Always retains
 * `{ packId, baseUrl: null, status, updatedAt }` across all 5 sidecar states.
 */
export function publishHostSidecarEndpointUpdate({
  packId,
  baseUrl = null,
  status = undefined,
  updatedAt = new Date().toISOString(),
} = {}) {
  const record = normalizeSidecarEndpointRecord({ packId, baseUrl, status, updatedAt })
  const bridge = getHostSidecarIpcBridge()
  bridge.latestByPack.set(record.packId, record)
  for (const runtime of [...bridge.attachedRuntimes]) {
    try {
      runtime.updateSidecarEndpoint(record)
    } catch {
      /* isolate runtime listener errors */
    }
  }
  return { ...record }
}

/**
 * Reset the narrow host sidecar IPC bridge buffer (strictly for isolated IPC bridge tests).
 */
export function resetHostSidecarBridgeForTest() {
  const bridge = getHostSidecarIpcBridge()
  bridge.latestByPack.clear()
  bridge.attachedRuntimes.clear()
}

// --- Canonical Shared Host Utilities ---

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

function cloneBindingsObject(rawBindings) {
  if (!isPlainObject(rawBindings)) return {}
  const copy = {}
  for (const [slotId, slot] of Object.entries(rawBindings)) {
    if (typeof slot === 'string' && slot.trim()) {
      copy[slotId] = {
        path: slot.trim(),
        schemaVersion: null,
        required: false,
      }
      continue
    }
    if (!isPlainObject(slot)) continue
    copy[slotId] = {
      path: typeof slot.path === 'string' ? slot.path : '',
      schemaVersion: typeof slot.schemaVersion === 'string' ? slot.schemaVersion : null,
      required: Boolean(slot.required),
    }
  }
  return copy
}

/**
 * Single canonical Dataset Binding resolver shared across all host modules.
 * Resolution priority: explicit `getBindingsForPack` -> explicit `domainPackBindings`
 * config override -> `domainRuntime.getBindingsForPack` -> `ctx.phytorySidecars.getBindings` -> `{}`.
 */
export function resolvePackBindingsGetter({
  domainRuntime = null,
  ctx = null,
  domainPackBindings = null,
  getBindingsForPack = null,
} = {}) {
  if (typeof getBindingsForPack === 'function') {
    return (packId) => {
      if (typeof packId !== 'string' || !packId.trim()) return {}
      return getBindingsForPack(packId.trim()) ?? {}
    }
  }
  return (packId) => {
    if (typeof packId !== 'string' || !packId.trim()) return {}
    const cleanId = packId.trim()
    if (isPlainObject(domainPackBindings) && Object.hasOwn(domainPackBindings, cleanId)) {
      return cloneBindingsObject(domainPackBindings[cleanId])
    }
    if (domainRuntime && typeof domainRuntime.getBindingsForPack === 'function') {
      return domainRuntime.getBindingsForPack(cleanId)
    }
    const sidecarsSvc = safeService(ctx, 'phytorySidecars')
    if (sidecarsSvc && typeof sidecarsSvc.getBindings === 'function') {
      return sidecarsSvc.getBindings(cleanId) ?? {}
    }
    return {}
  }
}

// --- Single-Pass Declarative Extractors ---

function extractValidatedReportPresets(rawPresets, packId) {
  const list = []
  const seen = new Set()
  if (!Array.isArray(rawPresets)) return list
  for (const raw of rawPresets) {
    const check = validateDomainReportPreset(raw, {
      packId,
      hasSidecar: true,
      requireDeclaredSidecar: false,
    })
    if (!check.ok || seen.has(check.preset.id)) continue
    seen.add(check.preset.id)
    list.push(check.preset)
  }
  return list
}

function extractValidatedStageActions(rawActions, packId) {
  const list = []
  const seen = new Set()
  if (!Array.isArray(rawActions)) return list
  for (const raw of rawActions) {
    const check = validateDomainStageActionDef(raw, { packId })
    if (!check.ok || seen.has(check.actionDef.name)) continue
    seen.add(check.actionDef.name)
    list.push(check.actionDef)
  }
  return list
}

function extractValidatedStageViews(rawViews) {
  const list = []
  const seen = new Set()
  if (!Array.isArray(rawViews)) return list
  for (const raw of rawViews) {
    const check = validateStageViewDef(raw)
    if (!check.ok || seen.has(check.stageView.id)) continue
    seen.add(check.stageView.id)
    list.push(check.stageView)
  }
  return list
}

export function collectInlineDomainReportPresets(extraDomainExtensions = []) {
  const seen = new Set()
  const out = []
  if (!Array.isArray(extraDomainExtensions)) return out
  for (const item of extraDomainExtensions) {
    if (!isPlainObject(item) || typeof item.id !== 'string' || !PACK_ID_RE.test(item.id)) continue
    const presets = extractValidatedReportPresets(item.reportPresets, item.id)
    const packName = typeof item.name === 'string' && item.name.trim() ? item.name.trim() : item.id
    for (const preset of presets) {
      if (seen.has(preset.id)) continue
      seen.add(preset.id)
      out.push({
        ...preset,
        packId: preset.packId || item.id,
        ...(packName ? { packName } : {}),
      })
    }
  }
  return out
}

export function collectInlineDomainStageActions(extraDomainExtensions = []) {
  const seen = new Set()
  const out = []
  if (!Array.isArray(extraDomainExtensions)) return out
  for (const item of extraDomainExtensions) {
    if (!isPlainObject(item) || typeof item.id !== 'string' || !PACK_ID_RE.test(item.id)) continue
    const actions = extractValidatedStageActions(item.stageActions, item.id)
    for (const actionDef of actions) {
      if (seen.has(actionDef.name)) continue
      seen.add(actionDef.name)
      out.push(actionDef)
    }
  }
  return out
}

export function collectInlineDomainStageViews(extraDomainExtensions = []) {
  const seen = new Set()
  const out = []
  if (!Array.isArray(extraDomainExtensions)) return out
  for (const item of extraDomainExtensions) {
    if (!isPlainObject(item) || typeof item.id !== 'string' || !PACK_ID_RE.test(item.id)) continue
    const views = extractValidatedStageViews(item.stageViews)
    const packName = typeof item.name === 'string' && item.name.trim() ? item.name.trim() : item.id
    for (const view of views) {
      if (seen.has(view.id)) continue
      seen.add(view.id)
      out.push({
        ...view,
        packId: item.id,
        ...(packName ? { packName } : {}),
      })
    }
  }
  return out
}

// --- Zero-Copy Domain Skill Helpers & SkillProvider ---

function assertSafeRelativePackPath(relPath) {
  if (typeof relPath !== 'string' || !relPath.trim() || relPath.includes('\0') || relPath.includes('\\')) {
    return null
  }
  const clean = relPath.trim().replace(/^\.\//, '')
  if (!clean || clean.startsWith('/') || clean.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')) {
    return null
  }
  return clean
}

async function readSafeContainedJsonFile(realVersionDir, relPath) {
  const cleanRel = assertSafeRelativePackPath(relPath)
  if (!cleanRel) return null
  const res = await readConfinedFile({
    rootDir: realVersionDir,
    relativePath: cleanRel,
    symlinkPolicy: SYMLINK_POLICIES.REJECT_ALL,
    maxBytes: DOMAIN_INDEX_MAX_BYTES,
    encoding: 'utf8',
  })
  if (!res.ok) return null
  return JSON.parse(res.body)
}

function buildRouteSummary(skill) {
  if (typeof skill.routeSummary === 'string' && skill.routeSummary.trim()) {
    return skill.routeSummary.trim().slice(0, DOMAIN_SKILL_MAX_ROUTE_SUMMARY_CHARS)
  }
  const desc = typeof skill.description === 'string' ? skill.description.trim() : ''
  return desc.slice(0, DOMAIN_SKILL_MAX_ROUTE_SUMMARY_CHARS)
}

function normalizeHostSkillEntries({
  packId,
  presetId,
  skillMounting,
  packVersionDir,
  skills,
}) {
  const out = []
  for (const skill of skills) {
    const cleanRel = assertSafeRelativePackPath(skill.path)
    if (!cleanRel) continue
    const skillPath = packVersionDir ? resolve(packVersionDir, cleanRel) : null
    if (packVersionDir && (!skillPath || !skillPath.startsWith(packVersionDir + sep))) continue
    const resourceDir = skillPath ? dirname(skillPath) : null
    out.push({
      name: skill.name,
      path: cleanRel,
      role: 'research-action',
      description: skill.description,
      invocationPolicy: skill.invocationPolicy,
      disableModelInvocation: skill.disableModelInvocation === true,
      packId,
      presetId: presetId ?? null,
      skillMounting,
      packVersionDir: packVersionDir ?? null,
      skillPath,
      resourceDir,
      group: skill.group ?? null,
      groupLabel: skill.groupLabel ?? null,
      routeSummary: buildRouteSummary(skill),
      titleZh: skill.titleZh ?? skill.name,
      requiredDatasetSlots: Array.isArray(skill.requiredDatasetSlots) ? [...skill.requiredDatasetSlots] : [],
      requiresWorkspaceSignals: Array.isArray(skill.requiresWorkspaceSignals) ? [...skill.requiresWorkspaceSignals] : [],
      keywords: Array.isArray(skill.keywords) ? [...skill.keywords] : [],
      ...(typeof skill.order === 'number' ? { order: skill.order } : {}),
      ...(typeof skill.insertAfter === 'string' ? { insertAfter: skill.insertAfter } : {}),
    })
  }
  return out
}

function matchesWorkspaceSignals(entry, signalSet) {
  const reqs = Array.isArray(entry.requiresWorkspaceSignals) ? entry.requiresWorkspaceSignals : []
  for (const req of reqs) {
    if (!signalSet.has(String(req).trim().toLowerCase())) return false
  }
  return true
}

function buildIndexedSkillViews(entries, { workspaceSignals = [], getBindingsForPack, includeUnreadyDatasets = false } = {}) {
  const signalSet = new Set(
    (Array.isArray(workspaceSignals) ? workspaceSignals : [])
      .map((s) => String(s).trim().toLowerCase())
      .filter(Boolean),
  )
  const bindingsCache = new Map()
  const readBindings = (packId) => {
    if (!bindingsCache.has(packId)) {
      bindingsCache.set(packId, typeof getBindingsForPack === 'function' ? (getBindingsForPack(packId) ?? {}) : {})
    }
    return bindingsCache.get(packId)
  }

  const out = []
  for (const entry of entries) {
    if (!matchesWorkspaceSignals(entry, signalSet)) continue
    const readiness = evaluateSkillDatasetReadiness(entry, readBindings(entry.packId))
    if (!includeUnreadyDatasets && !readiness.datasetReady) continue
    out.push({
      name: entry.name,
      packId: entry.packId,
      presetId: entry.presetId,
      role: entry.role,
      invocationPolicy: entry.invocationPolicy,
      disableModelInvocation: entry.disableModelInvocation,
      skillMounting: entry.skillMounting,
      description: entry.description,
      titleZh: entry.titleZh,
      group: entry.group,
      groupLabel: entry.groupLabel,
      routeSummary: entry.routeSummary,
      skillPath: entry.skillPath,
      resourceDir: entry.resourceDir,
      requiredDatasetSlots: [...entry.requiredDatasetSlots],
      requiresWorkspaceSignals: [...entry.requiresWorkspaceSignals],
      datasetReady: readiness.datasetReady,
      missingDatasetSlots: [...readiness.missingDatasetSlots],
      guidanceRoute: readiness.guidanceRoute,
      keywords: [...entry.keywords],
      ...(entry.order !== undefined ? { order: entry.order } : {}),
      ...(entry.insertAfter !== undefined ? { insertAfter: entry.insertAfter } : {}),
    })
  }
  return out
}

function deriveContainedRelPath(rootRaw, rootReal, targetPath) {
  if (typeof targetPath !== 'string' || !targetPath.trim()) return null
  const resolvedTarget = resolve(targetPath)
  let rel = relative(rootReal, resolvedTarget)
  if (rel.startsWith('..') || isAbsolute(rel)) {
    rel = relative(resolve(rootRaw), resolvedTarget)
  }
  if (!rel || rel === '.' || rel.startsWith('..') || isAbsolute(rel)) return null
  return rel.split(sep).join('/')
}

/**
 * Zero-copy read of a domain pack `SKILL.md` directly from its unpacked immutable
 * version directory (`packages/<packId>/versions/<semver>/skills/<name>/SKILL.md`),
 * enforcing `'reject-all'` symlink denial and realpath containment.
 */
export async function readZeroCopyDomainSkill(entry, { signal } = {}) {
  if (signal?.aborted) {
    throw signal.reason instanceof Error ? signal.reason : new Error('Skill read aborted')
  }
  if (!entry || typeof entry.skillPath !== 'string' || typeof entry.packVersionDir !== 'string') {
    return undefined
  }
  const rootCheck = await resolveConfinedPath({
    rootDir: entry.packVersionDir,
    segments: [],
    symlinkPolicy: SYMLINK_POLICIES.REJECT_ALL,
    expect: 'directory',
    allowRootSelf: true,
  })
  if (!rootCheck.ok) return undefined
  const realRoot = rootCheck.rootReal

  const skillRel = deriveContainedRelPath(entry.packVersionDir, realRoot, entry.skillPath)
  if (!skillRel) return undefined
  const resourceDirRel = deriveContainedRelPath(entry.packVersionDir, realRoot, entry.resourceDir)
  if (!resourceDirRel) return undefined

  const skillRead = await readConfinedFile({
    rootDir: realRoot,
    relativePath: skillRel,
    symlinkPolicy: SYMLINK_POLICIES.REJECT_ALL,
    encoding: 'utf8',
    signal,
  })
  if (!skillRead.ok) return undefined

  const dirCheck = await resolveConfinedPath({
    rootDir: realRoot,
    relativePath: resourceDirRel,
    symlinkPolicy: SYMLINK_POLICIES.REJECT_ALL,
    expect: 'directory',
  })
  if (!dirCheck.ok) return undefined

  const parsed = parseMarkdownFrontmatter(skillRead.body)
  if (!parsed.ok) return undefined
  const fm = parsed.frontmatter || {}
  if (typeof fm.name !== 'string' || fm.name.trim() !== entry.name) return undefined
  const description = typeof fm.description === 'string' && fm.description.trim()
    ? fm.description.trim()
    : entry.description
  if (!description) return undefined

  return {
    name: entry.name,
    description,
    body: parsed.body,
    skillPath: skillRead.target,
    resourceDir: dirCheck.targetReal,
  }
}

/**
 * Create a generic read-only `domain-packs` SkillProvider compatible with
 * `@deepseek-ai/dsh-skill` `ctx.skills.registerProvider(...)`.
 */
export function createDomainPacksSkillProvider({
  entries = [],
  getBindingsForPack = null,
  domainRuntime = null,
  ctx = null,
  domainPackBindings = null,
  detectSignals = detectGitWorkspaceSignals,
  providerName = DOMAIN_PACK_SKILL_PROVIDER_NAME,
  rank = DOMAIN_PACK_SKILL_RANK,
} = {}) {
  const safeEntries = Array.isArray(entries) ? entries : []
  const bindingsGetter = resolvePackBindingsGetter({
    domainRuntime,
    ctx,
    domainPackBindings,
    getBindingsForPack,
  })

  return {
    name: providerName,
    async list(options = {}) {
      if (options?.signal?.aborted) {
        throw options.signal.reason instanceof Error ? options.signal.reason : new Error('Skill list aborted')
      }
      const signals = typeof detectSignals === 'function' ? (detectSignals(options?.cwd) ?? []) : []
      const signalSet = new Set(signals.map((s) => String(s).trim().toLowerCase()).filter(Boolean))
      const bindingsCache = new Map()
      const readBindings = (packId) => {
        if (!bindingsCache.has(packId)) {
          bindingsCache.set(packId, bindingsGetter(packId) ?? {})
        }
        return bindingsCache.get(packId)
      }

      const candidates = []
      for (const entry of safeEntries) {
        if (!entry || !entry.skillPath || !entry.resourceDir) continue
        if (!matchesWorkspaceSignals(entry, signalSet)) continue
        const readiness = evaluateSkillDatasetReadiness(entry, readBindings(entry.packId))
        if (!readiness.datasetReady) continue

        const invocation = entry.skillMounting === 'dynamic'
          ? { modelInvocable: false, userInvocable: true }
          : {
              modelInvocable: entry.invocationPolicy === 'composable' && entry.disableModelInvocation !== true,
              userInvocable: true,
            }

        candidates.push({
          name: entry.name,
          description: entry.description,
          invocation,
          source: `domain-pack:${entry.packId}`,
          provider: providerName,
          rank,
          locator: entry,
          resourceBase: {
            kind: 'directory',
            path: entry.resourceDir,
          },
          path: entry.skillPath,
        })
      }
      return candidates
    },
    async get(candidate, options = {}) {
      const entry = candidate?.locator
      if (!entry) return undefined
      const loaded = await readZeroCopyDomainSkill(entry, { signal: options?.signal })
      if (!loaded) return undefined
      return {
        name: loaded.name,
        description: loaded.description,
        invocation: candidate.invocation,
        source: candidate.source,
        provider: providerName,
        resourceBase: {
          kind: 'directory',
          path: loaded.resourceDir,
        },
        path: loaded.skillPath,
        content: loaded.body,
      }
    },
  }
}

// --- Fallback Base Preset Composition ---

/**
 * Fallback composition mirroring `@deepseek-ai/dsh-web-app/presets/{standard,ptc}.patch.yml`
 * when `agentPresets.definitions` is unavailable (e.g. mocked unit tests).
 */
export function buildFallbackBasePresetPlugins(basePreset = 'standard') {
  const isWin = process.platform === 'win32'
  const isPtc = basePreset === 'ptc'
  const rows = [
    {
      id: 'persona',
      name: '@deepseek-ai/dsh-persona',
      config: { prefix: 'You are a coding agent powered by the {{model}} model.' },
    },
    {
      id: 'agent-instructions',
      name: '@deepseek-ai/dsh-agent-instructions',
      config: { maxBytes: 65536 },
    },
    { id: 'time-context', name: '@deepseek-ai/dsh-time-context' },
    { id: 'tool-bash', name: '@deepseek-ai/dsh-tool-bash', disabled: isWin },
    { id: 'tool-pwsh', name: '@deepseek-ai/dsh-tool-pwsh', disabled: !isWin },
    { id: 'tool-fs', name: '@deepseek-ai/dsh-tool-fs' },
    {
      id: 'tool-fs-search',
      name: '@deepseek-ai/dsh-tool-fs-search',
      config: { sampleOverCapGlobResults: false },
    },
    { id: 'tool-jobs', name: '@deepseek-ai/dsh-tool-jobs' },
    { id: 'tool-schedule', name: '@deepseek-ai/dsh-tool-schedule' },
    { id: 'skill-filesystem', name: '@deepseek-ai/dsh-skill-filesystem' },
    { id: 'tool-skill', name: '@deepseek-ai/dsh-tool-skill' },
    { id: 'command-goal', name: '@deepseek-ai/dsh-command-goal' },
    { id: 'tool-goal', name: '@deepseek-ai/dsh-tool-goal' },
    {
      id: 'planning',
      name: 'cordis:group',
      group: true,
      isolate: { planMode: true },
      config: [{ id: 'plan-mode', name: '@deepseek-ai/dsh-plan-mode' }],
    },
    {
      id: 'compaction',
      name: 'cordis:group',
      group: true,
      isolate: { compaction: true, toolResultPruner: true },
      config: [
        { id: 'compaction-basic', name: '@deepseek-ai/dsh-compaction-basic' },
        { id: 'command-compact', name: '@deepseek-ai/dsh-command-compact' },
        {
          id: 'tool-result-pruner',
          name: '@deepseek-ai/dsh-compaction-tool-result-pruner',
          config: { thresholdChars: 8192, headChars: 4096, tailChars: 1024 },
        },
      ],
    },
    {
      id: 'delegation',
      name: 'cordis:group',
      group: true,
      isolate: { workflowEngine: true },
      config: [
        { id: 'tool-subagent-control', name: '@deepseek-ai/dsh-tool-subagent-control' },
        { id: 'tool-subagent-list-agents', name: '@deepseek-ai/dsh-tool-subagent-control/list-agents' },
        {
          id: 'tool-subagent',
          name: '@deepseek-ai/dsh-tool-subagent',
          config: { provider: 'spawn', toolName: 'subagent', modelSelectionSettings: true },
        },
        {
          id: 'tool-subagent-fork',
          name: '@deepseek-ai/dsh-tool-subagent',
          config: { provider: 'fork', toolName: 'subagent_fork' },
        },
        {
          id: 'workflow-ptc',
          name: '@deepseek-ai/dsh-workflow-ptc',
          ...(isPtc ? { disabled: true } : {}),
          config: { provider: 'spawn' },
        },
        {
          id: 'tool-workflow',
          name: '@deepseek-ai/dsh-tool-workflow',
          ...(isPtc ? { disabled: true } : {}),
        },
      ],
    },
    { id: 'tool-ask-user', name: '@deepseek-ai/dsh-tool-ask-user' },
    {
      id: 'tool-todo',
      name: '@deepseek-ai/dsh-tool-todo',
      config: { allowParallelInProgress: true },
    },
    {
      id: 'tool-web',
      name: '@deepseek-ai/dsh-tool-web',
      config: { fetch: true, searchTimeoutMs: 60000 },
    },
  ]
  if (isPtc) {
    rows.push({
      id: 'tool-presentation',
      name: '@deepseek-ai/dsh-agent-tool-presentation',
      config: { mode: 'ptc' },
    })
  }
  rows.push(
    { id: 'present', name: '@deepseek-ai/dsh-tool-present' },
    { id: 'tool-plugin-manager', name: '@deepseek-ai/dsh-plugin-manager/tools', disabled: true },
    { id: 'tool-plugin-market', name: '@deepseek-ai/dsh-plugin-market/tools', disabled: true },
  )
  return rows
}

function resolveDshAnchorBaseUrl(config, baseRecord) {
  if (typeof baseRecord?.context?.baseUrl === 'string' && baseRecord.context.baseUrl.trim()) {
    return baseRecord.context.baseUrl.trim()
  }
  if (typeof config?.dshNodeModulesDir === 'string' && config.dshNodeModulesDir.trim()) {
    const webAppPkg = join(config.dshNodeModulesDir.trim(), '@deepseek-ai', 'dsh-web-app', 'package.json')
    if (existsSync(webAppPkg)) return pathToFileURL(webAppPkg).href
    const dshPkg = join(config.dshNodeModulesDir.trim(), '@deepseek-ai', 'dsh', 'package.json')
    return pathToFileURL(dshPkg).href
  }
  return undefined
}

async function waitForBasePresetRecord(agentPresets, basePreset) {
  const defs = agentPresets?.definitions
  if (!(defs instanceof Map)) return null
  const deadline = Date.now() + BASE_PRESET_WAIT_TIMEOUT_MS
  while (Date.now() <= deadline) {
    const rec = defs.get(basePreset)
    if (rec && Array.isArray(rec.config?.plugins)) return rec
    await new Promise((r) => setTimeout(r, BASE_PRESET_POLL_INTERVAL_MS))
  }
  return defs.get(basePreset) ?? null
}

function summarizePublicDomainMode(record) {
  const dm = record.domainMode
  return {
    presetId: dm.presetId,
    packId: record.packId,
    packName: record.packName,
    name: dm.name,
    description: dm.description,
    ...(typeof dm.order === 'number' ? { order: dm.order } : {}),
    basePreset: dm.basePreset,
    skillMounting: dm.skillMounting,
    subdomainCount: record.capabilities.subdomainCount,
    dynamicSkillCount: record.capabilities.dynamicSkillCount,
    totalSkillCount: record.capabilities.totalSkillCount,
    quickTaskCount: record.capabilities.quickTaskCount,
    readOnlyToolCount: record.capabilities.readOnlyToolCount,
    capabilities: record.capabilities,
    quickTasks: record.quickTasks,
  }
}

// --- Deep Host Domain Pack Runtime ---

/**
 * Create an isolated, self-contained Host Domain Pack Runtime instance owning:
 *   - Single-pass catalog validation & storage (skills, quickTasks, mcpServers,
 *     domainMode, reportPresets, stageActions, stageViews, workflowHooks)
 *   - 5-state sidecar endpoint tracking & Dataset Binding tracking
 *   - `phytorySidecars` Cordis service provider
 *   - Domain Mode `agentPreset` & zero-copy `SkillProvider` registration
 *   - Single canonical `GET /thoughtdag/api/workbench/extensions` & bundle routes
 */
export function createDomainPackHostRuntime(config = {}) {
  const runtimeId = randomUUID()
  const byPackId = new Map()
  const disabledPackStates = new Map()
  const byPresetId = new Map()
  const globalNonDomainPackIds = new Set()
  const publicExtensions = []
  const bundlePathByPackId = new Map()
  const sidecarEndpoints = new Map()
  const sidecarListeners = new Map()
  const packBindings = new Map()

  let dynamicSkillMountingService = null
  let catalogLoaded = false
  let boundRootCtx = null
  let bridgeDetacher = null

  function getSidecarEndpoint(packId) {
    if (typeof packId !== 'string' || !packId.trim()) return null
    const raw = sidecarEndpoints.get(packId.trim())
    if (!raw) return null
    return { ...raw }
  }

  function updateSidecarEndpoint({
    packId,
    baseUrl = null,
    status = undefined,
    updatedAt = new Date().toISOString(),
  } = {}) {
    const record = normalizeSidecarEndpointRecord({ packId, baseUrl, status, updatedAt })
    sidecarEndpoints.set(record.packId, record)
    const direct = sidecarListeners.get(record.packId)
    if (direct) {
      for (const listener of [...direct]) {
        try {
          listener({ ...record })
        } catch {
          /* isolate subscriber failures */
        }
      }
    }
    return { ...record }
  }

  function subscribeSidecarEndpoint(packId, listener) {
    if (typeof packId !== 'string' || !packId.trim() || typeof listener !== 'function') {
      return () => {}
    }
    const cleanId = packId.trim()
    let bucket = sidecarListeners.get(cleanId)
    if (!bucket) {
      bucket = new Set()
      sidecarListeners.set(cleanId, bucket)
    }
    bucket.add(listener)
    let disposed = false
    return () => {
      if (disposed) return
      disposed = true
      bucket.delete(listener)
      if (bucket.size === 0) {
        sidecarListeners.delete(cleanId)
      }
    }
  }

  function setPackBindings(bindingsByPack) {
    packBindings.clear()
    if (!isPlainObject(bindingsByPack)) return packBindings
    for (const [packId, slots] of Object.entries(bindingsByPack)) {
      if (typeof packId !== 'string' || !packId.trim()) continue
      packBindings.set(packId.trim(), cloneBindingsObject(slots))
    }
    return packBindings
  }

  function getBindingsForPack(packId) {
    if (typeof packId !== 'string' || !packId.trim()) return {}
    return cloneBindingsObject(packBindings.get(packId.trim()))
  }

  if (isPlainObject(config.domainPackBindings)) {
    setPackBindings(config.domainPackBindings)
  }

  if (config.sidecarEndpoints instanceof Map) {
    for (const [packId, raw] of config.sidecarEndpoints.entries()) {
      if (typeof packId !== 'string' || !packId.trim()) continue
      if (typeof raw === 'string') {
        updateSidecarEndpoint({ packId, baseUrl: raw, status: 'ready' })
      } else if (isPlainObject(raw)) {
        updateSidecarEndpoint({
          packId,
          baseUrl: raw.baseUrl ?? null,
          status: raw.status,
          updatedAt: raw.updatedAt,
        })
      }
    }
  } else if (isPlainObject(config.sidecarEndpoints)) {
    for (const [packId, raw] of Object.entries(config.sidecarEndpoints)) {
      if (typeof raw === 'string') {
        updateSidecarEndpoint({ packId, baseUrl: raw, status: 'ready' })
      } else if (isPlainObject(raw)) {
        updateSidecarEndpoint({
          packId,
          baseUrl: raw.baseUrl ?? null,
          status: raw.status,
          updatedAt: raw.updatedAt,
        })
      }
    }
  }

  const workflowHooks = createWorkflowHooksRegistry([], {
    getSidecarEndpoint,
    fetchFn: config.fetchFn,
    execFileFn: config.execFileFn,
  })

  function resetCatalogState() {
    byPackId.clear()
    disabledPackStates.clear()
    byPresetId.clear()
    globalNonDomainPackIds.clear()
    publicExtensions.length = 0
    bundlePathByPackId.clear()
    workflowHooks.clear()
  }

  function classifyDisabledExtensionEntry(item) {
    if (config.safeMode === true) {
      return { status: 'safe_mode_disabled', safeMode: true }
    }
    const status = typeof item.status === 'string' ? item.status.trim() : ''
    if (status && DISABLED_PACK_STATUS_SET.has(status)) {
      return { status, safeMode: status === 'safe_mode_disabled' }
    }
    if (item.enabled === false || item.disabled === true) {
      return { status: 'disabled', safeMode: false }
    }
    return null
  }

  /**
   * Single-pass validation & ingestion for one Domain Pack entry.
   * Never mutates caller input; validates every declarative section strictly once.
   */
  function ingestPackRecord(item, { realVersionDir, rawSkillsPayload, rawQuickTasksPayload }) {
    if (!isPlainObject(item) || typeof item.id !== 'string' || !PACK_ID_RE.test(item.id)) return null
    const packId = item.id
    if (byPackId.has(packId)) return null
    const packName = typeof item.name === 'string' && item.name.trim() ? item.name.trim() : packId

    const retiredFields = ['loopTemplates', 'factoryTemplates'].filter((key) => Object.hasOwn(item, key))
    if (retiredFields.length > 0) {
      console.warn(`Domain extension "${packId}": ignored retired template fields: ${retiredFields.join(', ')}`)
    }

    const validatedHooksRes = item.workflowHooks
      ? validateWorkflowHooks(item.workflowHooks, { packId, hasSidecar: true, requireDeclaredSidecar: false })
      : null
    const validatedHooks = validatedHooksRes?.ok ? validatedHooksRes.hooks : null
    if (validatedHooks) {
      workflowHooks.registerValidatedHooks(packId, packName, validatedHooks)
    }

    const reportPresets = extractValidatedReportPresets(item.reportPresets, packId)
    const stageActions = extractValidatedStageActions(item.stageActions, packId)
    const stageViews = extractValidatedStageViews(item.stageViews)

    let domainMode = null
    if (isPlainObject(item.domainMode)) {
      const dmCheck = validateDomainModeConfig(item.domainMode)
      if (dmCheck.ok && !BUILTIN_PRESET_IDS.has(dmCheck.domainMode.presetId)) {
        domainMode = dmCheck.domainMode
      }
    }

    let validatedSkills = []
    if (rawSkillsPayload !== null) {
      const check = validateDomainPackSkillsIndex(rawSkillsPayload)
      if (check.ok) validatedSkills = check.skills
    }

    let validatedQuickTasks = []
    if (rawQuickTasksPayload !== null) {
      const qtCheck = validateDomainPackQuickTasksIndex(rawQuickTasksPayload, {
        declaredSkillNames: validatedSkills.map((s) => s.name),
      })
      if (qtCheck.ok) validatedQuickTasks = qtCheck.quickTasks
    }

    const rawMcpServers = Array.isArray(item.mcpServers) ? item.mcpServers : []
    const mcpServers = rawMcpServers
      .filter((srv) => isPlainObject(srv) && typeof srv.serverName === 'string' && srv.serverName.trim())
      .map((srv) => {
        const transport = srv.transport === 'streamable-http' ? 'streamable-http' : 'stdio'
        const endpointScope = typeof srv.endpointScope === 'string'
          ? srv.endpointScope
          : (transport === 'stdio' ? 'local_stdio' : 'remote_https')
        const requiresRemoteAuthorization =
          typeof srv.requiresRemoteAuthorization === 'boolean'
            ? srv.requiresRemoteAuthorization
            : endpointScope === 'remote_https'
        const remoteAuthorized = requiresRemoteAuthorization ? srv.remoteAuthorized === true : false
        const enabled = srv.enabled !== false
        const active = typeof srv.active === 'boolean'
          ? srv.active
          : (requiresRemoteAuthorization ? (remoteAuthorized && enabled) : enabled)
        return {
          ...srv,
          packId,
          presetId: domainMode?.presetId ?? null,
          packVersionDir: realVersionDir,
          serverName: srv.serverName.trim(),
          transport,
          endpointScope,
          requiresRemoteAuthorization,
          readOnly: srv.readOnly === true,
          remoteAuthorized,
          enabled,
          active,
          declaredTools: Array.isArray(srv.declaredTools) ? srv.declaredTools.map((t) => ({ ...t })) : [],
          optionalCredentials: Array.isArray(srv.optionalCredentials) ? srv.optionalCredentials.map((c) => ({ ...c })) : [],
        }
      })

    const skillMounting = domainMode ? domainMode.skillMounting : 'static'
    const hostSkills = normalizeHostSkillEntries({
      packId,
      presetId: domainMode?.presetId ?? null,
      skillMounting,
      packVersionDir: realVersionDir,
      skills: validatedSkills,
    })

    const hasComputedCapabilityInputs =
      domainMode !== null
      || validatedSkills.length > 0
      || validatedQuickTasks.length > 0
      || mcpServers.length > 0

    const computedCapabilities = computeDomainModeStaticCapabilities({
      skillMounting,
      skills: validatedSkills,
      quickTasks: validatedQuickTasks,
      mcpServers,
    })
    const publicCapabilities = hasComputedCapabilityInputs
      ? computedCapabilities
      : (isPlainObject(item.capabilities) ? item.capabilities : null)

    // Public Domain Mode metadata strictly strips internal `environmentNote`
    const publicDomainMode = domainMode
      ? {
          presetId: domainMode.presetId,
          name: domainMode.name,
          description: domainMode.description,
          ...(typeof domainMode.order === 'number' ? { order: domainMode.order } : {}),
          basePreset: domainMode.basePreset,
          skillMounting: domainMode.skillMounting,
        }
      : null

    const publicSlashSkills = validatedSkills.length > 0
      ? validatedSkills.map((s) => ({
          name: s.name,
          role: s.role,
          invocationPolicy: s.invocationPolicy,
          description: s.description,
          ...(s.titleZh ? { titleZh: s.titleZh } : {}),
          ...(s.group ? { group: s.group } : {}),
          ...(s.groupLabel ? { groupLabel: s.groupLabel } : {}),
          ...(s.routeSummary ? { routeSummary: s.routeSummary } : {}),
          ...(Array.isArray(s.requiredDatasetSlots) && s.requiredDatasetSlots.length > 0
            ? { requiredDatasetSlots: [...s.requiredDatasetSlots] }
            : {}),
          ...(Array.isArray(s.requiresWorkspaceSignals) && s.requiresWorkspaceSignals.length > 0
            ? { requiresWorkspaceSignals: [...s.requiresWorkspaceSignals] }
            : {}),
          domainPackId: packId,
        }))
      : Array.isArray(item.slashSkills)
        ? item.slashSkills.filter(
            (s) => (typeof s === 'string' && s.trim()) || (isPlainObject(s) && typeof s.name === 'string' && s.name.trim()),
          )
        : []

    const publicMeta = {
      id: packId,
      name: packName,
      ...(typeof item.extensionModuleUrl === 'string' && SAFE_RELATIVE_URL_RE.test(item.extensionModuleUrl)
        ? { extensionModuleUrl: item.extensionModuleUrl }
        : {}),
      ledgerRoutes: Array.isArray(item.ledgerRoutes)
        ? item.ledgerRoutes.filter(
            (route) => (typeof route === 'string' && route.trim()) || (isPlainObject(route) && typeof route.id === 'string'),
          )
        : [],
      presets: Array.isArray(item.presets)
        ? item.presets.filter((preset) => typeof preset === 'string' && preset.trim())
        : [],
      ...(publicDomainMode ? { domainMode: publicDomainMode } : {}),
      ...(publicCapabilities ? { capabilities: publicCapabilities } : {}),
      ...(validatedQuickTasks.length > 0 ? { quickTasks: validatedQuickTasks } : {}),
      ...(publicSlashSkills.length > 0 ? { slashSkills: publicSlashSkills } : {}),
      ...(reportPresets.length > 0 ? { reportPresets } : {}),
      ...(stageActions.length > 0 ? { stageActions } : {}),
      ...(stageViews.length > 0 ? { stageViews } : {}),
      ...(validatedHooks ? { workflowHooks: validatedHooks } : {}),
      protocolPresets: isPlainObject(item.protocolPresets)
        ? Object.fromEntries(
            Object.entries(item.protocolPresets).filter(
              ([key, val]) => typeof key === 'string' && key && typeof val === 'string' && val,
            ),
          )
        : {},
    }

    const bundlePath = typeof item.extensionBundlePath === 'string' && !item.extensionBundlePath.includes('\0')
      ? item.extensionBundlePath
      : null

    const declaredDatasetSlots = new Set()
    const requiredDatasetSlots = new Set()
    if (Array.isArray(item.dataRequirements)) {
      for (const req of item.dataRequirements) {
        const slot = typeof req === 'string' ? req.trim() : (typeof req?.id === 'string' ? req.id.trim() : '')
        if (!slot) continue
        declaredDatasetSlots.add(slot)
        if (typeof req === 'string' || req?.required !== false) {
          requiredDatasetSlots.add(slot)
        }
      }
    } else if (Array.isArray(item.declaredDatasetSlots)) {
      for (const slot of item.declaredDatasetSlots) {
        const clean = typeof slot === 'string' ? slot.trim() : ''
        if (clean) declaredDatasetSlots.add(clean)
      }
    }
    if (Array.isArray(item.requiredDatasetSlots)) {
      for (const slot of item.requiredDatasetSlots) {
        const clean = typeof slot === 'string' ? slot.trim() : ''
        if (clean) {
          declaredDatasetSlots.add(clean)
          requiredDatasetSlots.add(clean)
        }
      }
    }

    const record = {
      packId,
      packName,
      packVersionDir: realVersionDir,
      declaredDatasetSlots,
      requiredDatasetSlots,
      domainMode,
      skills: hostSkills,
      quickTasks: validatedQuickTasks,
      mcpServers,
      capabilities: computedCapabilities,
      reportPresets,
      stageActions,
      stageViews,
      workflowHooks: validatedHooks,
      publicMeta,
      bundlePath,
    }

    byPackId.set(packId, record)
    publicExtensions.push(publicMeta)
    bundlePathByPackId.set(packId, bundlePath)

    if (domainMode) {
      byPresetId.set(domainMode.presetId, record)
      globalNonDomainPackIds.delete(packId)
    } else if (hostSkills.length > 0) {
      globalNonDomainPackIds.add(packId)
    }

    return record
  }

  /**
   * Load verified lightweight indexes (`skillsIndexPath` / `quickTasksIndexPath`)
   * or inline arrays and validate every Domain Pack section in a single pass.
   */
  async function loadCatalog(rawExtensions = config.domainExtensions) {
    resetCatalogState()
    const loaded = []
    if (Array.isArray(rawExtensions)) {
      for (const item of rawExtensions) {
        if (!isPlainObject(item) || typeof item.id !== 'string' || !PACK_ID_RE.test(item.id)) continue
        if (byPackId.has(item.id)) continue
        const disabledInfo = classifyDisabledExtensionEntry(item)
        if (disabledInfo) {
          if (!disabledPackStates.has(item.id)) {
            disabledPackStates.set(item.id, disabledInfo)
          }
          continue
        }

        let realVersionDir = null
        if (typeof item.packVersionDir === 'string' && item.packVersionDir.trim() && isAbsolute(item.packVersionDir.trim())) {
          const dirCheck = await resolveConfinedPath({
            rootDir: item.packVersionDir.trim(),
            segments: [],
            symlinkPolicy: SYMLINK_POLICIES.REJECT_ALL,
            expect: 'directory',
            allowRootSelf: true,
          })
          if (dirCheck.ok) {
            realVersionDir = dirCheck.rootReal
          }
        }

        let rawSkillsPayload = null
        if (typeof item.skillsIndexPath === 'string' && item.skillsIndexPath.trim() && realVersionDir) {
          try {
            rawSkillsPayload = await readSafeContainedJsonFile(realVersionDir, item.skillsIndexPath.trim())
          } catch {
            rawSkillsPayload = null
          }
        } else if (Array.isArray(item.inlineSkills)) {
          rawSkillsPayload = item.inlineSkills
        } else if (Array.isArray(item.skills)) {
          rawSkillsPayload = item.skills
        }

        let rawQuickTasksPayload = null
        if (typeof item.quickTasksIndexPath === 'string' && item.quickTasksIndexPath.trim() && realVersionDir) {
          try {
            rawQuickTasksPayload = await readSafeContainedJsonFile(realVersionDir, item.quickTasksIndexPath.trim())
          } catch {
            rawQuickTasksPayload = null
          }
        } else if (Array.isArray(item.inlineQuickTasks)) {
          rawQuickTasksPayload = item.inlineQuickTasks
        } else if (Array.isArray(item.quickTasks)) {
          rawQuickTasksPayload = item.quickTasks
        }

        const record = ingestPackRecord(item, {
          realVersionDir,
          rawSkillsPayload,
          rawQuickTasksPayload,
        })
        if (record) loaded.push(record)
      }
    }
    catalogLoaded = true
    return loaded
  }

  /**
   * Synchronous single-pass catalog load for inline extensions without on-disk index files.
   */
  function loadCatalogSync(rawExtensions = config.domainExtensions) {
    resetCatalogState()
    const loaded = []
    if (Array.isArray(rawExtensions)) {
      for (const item of rawExtensions) {
        if (!isPlainObject(item) || typeof item.id !== 'string' || !PACK_ID_RE.test(item.id)) continue
        if (byPackId.has(item.id)) continue
        const disabledInfo = classifyDisabledExtensionEntry(item)
        if (disabledInfo) {
          if (!disabledPackStates.has(item.id)) {
            disabledPackStates.set(item.id, disabledInfo)
          }
          continue
        }

        const realVersionDir =
          typeof item.packVersionDir === 'string' && item.packVersionDir.trim() && isAbsolute(item.packVersionDir.trim())
            ? item.packVersionDir.trim()
            : null
        const rawSkillsPayload = Array.isArray(item.inlineSkills)
          ? item.inlineSkills
          : (Array.isArray(item.skills) ? item.skills : null)
        const rawQuickTasksPayload = Array.isArray(item.inlineQuickTasks)
          ? item.inlineQuickTasks
          : (Array.isArray(item.quickTasks) ? item.quickTasks : null)

        const record = ingestPackRecord(item, {
          realVersionDir,
          rawSkillsPayload,
          rawQuickTasksPayload,
        })
        if (record) loaded.push(record)
      }
    }
    catalogLoaded = true
    return loaded
  }

  function getPackEntry(packId) {
    if (typeof packId !== 'string' || !packId.trim()) return null
    return byPackId.get(packId.trim()) ?? null
  }

  function getDomainModeEntryByPresetId(presetId) {
    if (typeof presetId !== 'string' || !presetId.trim()) return null
    const clean = presetId.trim()
    if (BUILTIN_PRESET_IDS.has(clean)) return null
    return byPresetId.get(clean) ?? null
  }

  function getDomainModes() {
    const list = [...byPresetId.values()].map(summarizePublicDomainMode)
    list.sort((a, b) => (a.order ?? Infinity) - (b.order ?? Infinity) || a.presetId.localeCompare(b.presetId))
    return list
  }

  function getQuickTasksForPreset(presetId) {
    const entry = getDomainModeEntryByPresetId(presetId)
    if (!entry) return []
    return entry.quickTasks.map((qt) => ({ ...qt }))
  }

  function getQuickTasksByPreset() {
    const modes = getDomainModes()
    return Object.fromEntries(modes.map((dm) => [dm.presetId, dm.quickTasks]))
  }

  function getMcpServersForPreset(presetId) {
    const entry = getDomainModeEntryByPresetId(presetId)
    if (!entry || !Array.isArray(entry.mcpServers)) return []
    return entry.mcpServers.map((srv) => ({ ...srv }))
  }

  function getAllMcpServers() {
    const out = []
    for (const rec of byPackId.values()) {
      if (!Array.isArray(rec.mcpServers)) continue
      for (const srv of rec.mcpServers) {
        out.push({ ...srv })
      }
    }
    return out
  }

  function getDomainSkillIndexForPreset(
    presetId,
    { workspaceSignals = [], getBindingsForPack: overrideGetter = null, includeUnreadyDatasets = false } = {},
  ) {
    const record = getDomainModeEntryByPresetId(presetId)
    if (!record) return []
    return buildIndexedSkillViews(record.skills, {
      workspaceSignals,
      getBindingsForPack: typeof overrideGetter === 'function' ? overrideGetter : getBindingsForPack,
      includeUnreadyDatasets,
    })
  }

  function getGlobalNonDomainModeSkills({
    workspaceSignals = [],
    getBindingsForPack: overrideGetter = null,
    includeUnreadyDatasets = false,
  } = {}) {
    const all = []
    for (const packId of globalNonDomainPackIds) {
      const rec = byPackId.get(packId)
      if (rec) all.push(...rec.skills)
    }
    return buildIndexedSkillViews(all, {
      workspaceSignals,
      getBindingsForPack: typeof overrideGetter === 'function' ? overrideGetter : getBindingsForPack,
      includeUnreadyDatasets,
    })
  }

  function getRawGlobalNonDomainModeSkillEntries() {
    const all = []
    for (const packId of globalNonDomainPackIds) {
      const rec = byPackId.get(packId)
      if (rec) all.push(...rec.skills)
    }
    return all
  }

  function getAllRegisteredDomainSkills() {
    const out = []
    for (const rec of byPackId.values()) {
      for (const s of rec.skills) {
        out.push({
          name: s.name,
          role: s.role,
          invocationPolicy: s.invocationPolicy,
          disableModelInvocation: s.disableModelInvocation,
          description: s.description,
          titleZh: s.titleZh,
          domainPackId: s.packId,
          presetId: s.presetId,
          skillMounting: s.skillMounting,
          group: s.group,
          groupLabel: s.groupLabel,
          routeSummary: s.routeSummary,
          requiredDatasetSlots: [...s.requiredDatasetSlots],
          requiresWorkspaceSignals: [...s.requiresWorkspaceSignals],
          keywords: [...s.keywords],
        })
      }
    }
    return out
  }

  function getReportPresets(extraDomainExtensions = []) {
    const seen = new Set()
    const out = []
    const pushFrom = (packId, packName, presets) => {
      for (const preset of presets) {
        if (seen.has(preset.id)) continue
        seen.add(preset.id)
        out.push({
          ...preset,
          packId: preset.packId || packId,
          ...(packName ? { packName } : {}),
        })
      }
    }
    if (Array.isArray(extraDomainExtensions) && extraDomainExtensions.length > 0) {
      for (const preset of collectInlineDomainReportPresets(extraDomainExtensions)) {
        if (seen.has(preset.id)) continue
        seen.add(preset.id)
        out.push(preset)
      }
    }
    for (const entry of byPackId.values()) {
      pushFrom(entry.packId, entry.packName, entry.reportPresets)
    }
    return out
  }

  function getStageActions(extraDomainExtensions = []) {
    const seen = new Set()
    const out = []
    if (Array.isArray(extraDomainExtensions) && extraDomainExtensions.length > 0) {
      for (const actionDef of collectInlineDomainStageActions(extraDomainExtensions)) {
        if (seen.has(actionDef.name)) continue
        seen.add(actionDef.name)
        out.push(actionDef)
      }
    }
    for (const entry of byPackId.values()) {
      for (const actionDef of entry.stageActions) {
        if (seen.has(actionDef.name)) continue
        seen.add(actionDef.name)
        out.push(actionDef)
      }
    }
    return out
  }

  function getStageViews(extraDomainExtensions = []) {
    const seen = new Set()
    const out = []
    if (Array.isArray(extraDomainExtensions) && extraDomainExtensions.length > 0) {
      for (const view of collectInlineDomainStageViews(extraDomainExtensions)) {
        if (seen.has(view.id)) continue
        seen.add(view.id)
        out.push(view)
      }
    }
    for (const entry of byPackId.values()) {
      for (const view of entry.stageViews) {
        if (seen.has(view.id)) continue
        seen.add(view.id)
        out.push({
          ...view,
          packId: entry.packId,
          ...(entry.packName ? { packName: entry.packName } : {}),
        })
      }
    }
    return out
  }

  /**
   * Build the official read-only `phytorySidecars` Cordis service (ADR-0017).
   */
  function createPhytorySidecarsService() {
    return Object.freeze({
      getEndpoint(packId) {
        return getSidecarEndpoint(packId)
      },
      getBindings(packId) {
        return getBindingsForPack(packId)
      },
      onChanged(packId, listener) {
        return subscribeSidecarEndpoint(packId, listener)
      },
    })
  }

  /**
   * Provide `phytorySidecars` directly on the Cordis root context.
   */
  function registerPhytorySidecars(ctx) {
    const service = createPhytorySidecarsService()
    let dispose = () => {}
    if (typeof ctx?.provide === 'function') {
      dispose = ctx.provide('phytorySidecars', service)
    }
    return { service, dispose }
  }

  /**
   * Connect this runtime to the narrow `host-entry.mjs` sidecar IPC bridge,
   * replaying any early updates received before boot completed.
   */
  function attachHostSidecarBridge() {
    const bridge = getHostSidecarIpcBridge()
    for (const rec of bridge.latestByPack.values()) {
      updateSidecarEndpoint(rec)
    }
    bridge.attachedRuntimes.add(runtime)
    let detached = false
    const detach = () => {
      if (detached) return
      detached = true
      bridge.attachedRuntimes.delete(runtime)
      if (bridgeDetacher === detach) bridgeDetacher = null
    }
    bridgeDetacher = detach
    return detach
  }

  function bindContext(ctx) {
    if (!ctx || typeof ctx !== 'object') return () => {}
    const rootCtx = safeReadRootCtx(ctx) ?? ctx
    boundRootCtx = rootCtx
    activeRuntimesByRootCtx.set(rootCtx, runtime)
    if (rootCtx !== ctx) {
      activeRuntimesByRootCtx.set(ctx, runtime)
    }
    return () => {
      if (activeRuntimesByRootCtx.get(rootCtx) === runtime) {
        activeRuntimesByRootCtx.delete(rootCtx)
      }
      if (rootCtx !== ctx && activeRuntimesByRootCtx.get(ctx) === runtime) {
        activeRuntimesByRootCtx.delete(ctx)
      }
      if (boundRootCtx === rootCtx) {
        boundRootCtx = null
      }
    }
  }

  /**
   * Register every enabled domain pack's `manifest.domainMode` as a custom `dsh`
   * `agentPreset` inheriting `standard` or `ptc` in its own isolated scope.
   */
  function registerDomainModePresets(ctx, overrideConfig = {}) {
    const effectiveConfig = { ...config, ...overrideConfig }
    const modes = getDomainModes()
    if (modes.length === 0) return Promise.resolve(() => {})
    bindContext(ctx)

    const tasks = []
    const disposers = []

    const mountWithPresets = async (pCtx) => {
      const agentPresets = safeService(pCtx, 'agentPresets')
      if (!agentPresets || typeof agentPresets.register !== 'function') return

      for (const modeSummary of modes) {
        const entry = getDomainModeEntryByPresetId(modeSummary.presetId)
        if (!entry || !entry.domainMode) continue
        const dm = entry.domainMode
        const basePreset = dm.basePreset === 'ptc' ? 'ptc' : 'standard'
        const baseRecord = await waitForBasePresetRecord(agentPresets, basePreset)
        const basePlugins = Array.isArray(baseRecord?.config?.plugins)
          ? structuredClone(baseRecord.config.plugins)
          : buildFallbackBasePresetPlugins(basePreset)

        const plugins = [
          ...basePlugins,
          {
            id: `phytory-domain-mode-${entry.packId}`,
            name: SCOPE_PLUGIN_URL,
            config: {
              runtimeId,
              packId: entry.packId,
              packName: entry.packName,
              presetId: dm.presetId,
              basePreset,
              skillMounting: dm.skillMounting,
              ...(dm.environmentNote ? { environmentNote: dm.environmentNote } : {}),
              ...(typeof effectiveConfig?.dshNodeModulesDir === 'string' && effectiveConfig.dshNodeModulesDir.trim()
                ? { dshNodeModulesDir: effectiveConfig.dshNodeModulesDir.trim() }
                : {}),
              ...(typeof effectiveConfig?.stateDir === 'string' && effectiveConfig.stateDir.trim()
                ? { stateDir: effectiveConfig.stateDir.trim() }
                : {}),
              ...(typeof (effectiveConfig?.pythonBin ?? effectiveConfig?.python) === 'string'
                && String(effectiveConfig?.pythonBin ?? effectiveConfig?.python).trim()
                ? { pythonBin: String(effectiveConfig?.pythonBin ?? effectiveConfig?.python).trim() }
                : {}),
              ...(typeof effectiveConfig?.nodeBin === 'string' && effectiveConfig.nodeBin.trim()
                ? { nodeBin: effectiveConfig.nodeBin.trim() }
                : {}),
            },
          },
        ]

        const resolvedBaseUrl = resolveDshAnchorBaseUrl(effectiveConfig, baseRecord)
        const registerCtx = resolvedBaseUrl && typeof pCtx.extend === 'function'
          ? pCtx.extend({ baseUrl: resolvedBaseUrl })
          : pCtx
        const targetPresets = safeService(registerCtx, 'agentPresets') ?? agentPresets

        try {
          const unregister = await targetPresets.register({
            id: dm.presetId,
            name: dm.name,
            description: dm.description,
            order: typeof dm.order === 'number' ? dm.order : 100,
            plugins,
          })
          if (typeof unregister === 'function') {
            disposers.push(unregister)
          }
        } catch (error) {
          const logger = safeService(pCtx, 'logger')
          const msg = `Failed to register domain mode preset "${dm.presetId}" (${entry.packId}): ${error instanceof Error ? error.message : String(error)}`
          if (typeof logger?.warn === 'function') logger.warn(msg)
          else console.warn(msg)
        }
      }
    }

    if (typeof ctx?.inject === 'function') {
      ctx.inject(['agentPresets'], (pCtx) => {
        const promise = mountWithPresets(pCtx)
        tasks.push(promise)
        if (typeof pCtx.effect === 'function') {
          pCtx.effect(() => async () => {
            await promise.catch(() => {})
            for (const dispose of disposers.splice(0).reverse()) {
              await Promise.resolve(dispose()).catch(() => {})
            }
          }, 'phytory domain mode presets')
        }
      })
    } else {
      tasks.push(mountWithPresets(ctx))
    }

    return Promise.all(tasks).then(() => async () => {
      for (const dispose of disposers.splice(0).reverse()) {
        await Promise.resolve(dispose()).catch(() => {})
      }
    })
  }

  /**
   * Register a global `domain-packs` SkillProvider ONLY for enabled packs that
   * declare skills WITHOUT a `domainMode` preset (so `domainMode` packs remain
   * strictly isolated to their own `agentPreset` scope).
   */
  function registerGlobalDomainPackSkillProvider(ctx, overrideConfig = {}) {
    const effectiveConfig = { ...config, ...overrideConfig }
    const entries = getRawGlobalNonDomainModeSkillEntries()
    if (entries.length === 0) return () => {}

    const mountProvider = (sCtx) => {
      const skills = safeService(sCtx, 'skills')
      if (!skills || typeof skills.registerProvider !== 'function') return () => {}
      const bindingsGetter = resolvePackBindingsGetter({
        domainRuntime: runtime,
        ctx: sCtx,
        domainPackBindings: effectiveConfig.domainPackBindings,
      })
      return skills.registerProvider(() =>
        createDomainPacksSkillProvider({
          entries,
          getBindingsForPack: bindingsGetter,
          providerName: DOMAIN_PACK_SKILL_PROVIDER_NAME,
          rank: DOMAIN_PACK_SKILL_RANK,
        }),
      )
    }

    if (typeof ctx?.inject === 'function') {
      let dispose = () => {}
      ctx.inject(['skills'], (sCtx) => {
        dispose = mountProvider(sCtx)
      })
      return () => dispose?.()
    }
    return mountProvider(ctx)
  }

  /**
   * Create the canonical read-only handlers for:
   *   - `GET /thoughtdag/api/workbench/extensions` (with optional `?presetId=...` query)
   *   - `GET/HEAD /thoughtdag/domain-packs/<packId>/extension.mjs`
   */
  function createExtensionsHandlers(overrideConfig = {}) {
    const effectiveConfig = { ...config, ...overrideConfig }
    const prefix = normalizeMountPrefix(effectiveConfig.mountPrefix)
    const trusted = trustedHostSet(effectiveConfig.trustedHosts)
    const packPrefix = `${prefix}/domain-packs/`

    const ensureCatalogReady = async () => {
      if (!catalogLoaded) {
        await loadCatalog(effectiveConfig.domainExtensions)
      }
    }

    const bindingsGetter = resolvePackBindingsGetter({
      domainRuntime: runtime,
      ctx: effectiveConfig.ctx ?? boundRootCtx,
      domainPackBindings: effectiveConfig.domainPackBindings,
      getBindingsForPack: effectiveConfig.getBindingsForPack,
    })

    const enrichPublicExtensionWithDatasetStatus = (ext) => {
      const record = byPackId.get(ext.id)
      if (!record) return ext
      const bindings = bindingsGetter(ext.id)
      const bindingsObj = isPlainObject(bindings) ? bindings : {}
      const boundDatasetSlots = Object.keys(bindingsObj)
        .map((slot) => slot.trim())
        .filter((slot) => slot && Boolean(bindingsObj[slot]))
      const boundSet = new Set(boundDatasetSlots)

      const requiredSlots = new Set(record.requiredDatasetSlots ?? [])
      for (const preset of record.reportPresets ?? []) {
        if (Array.isArray(preset.datasetRequirements)) {
          for (const slot of preset.datasetRequirements) {
            if (typeof slot === 'string' && slot.trim()) requiredSlots.add(slot.trim())
          }
        }
      }

      if (requiredSlots.size === 0 && boundDatasetSlots.length === 0) {
        return ext
      }
      const missingDatasetSlots = [...requiredSlots].filter((slot) => !boundSet.has(slot))
      return {
        ...ext,
        ...(requiredSlots.size > 0 ? { requiredDatasetSlots: [...requiredSlots] } : {}),
        ...(boundDatasetSlots.length > 0 ? { boundDatasetSlots } : {}),
        ...(missingDatasetSlots.length > 0 ? { missingDatasetSlots } : {}),
      }
    }

    const metadataHandler = async (req, res) => {
      try {
        fence(req, trusted, { allowedMethods: ['GET'] })
        let url
        try {
          url = new URL(req.url ?? '', 'http://localhost')
        } catch {
          fail(400, 'invalid request URL')
        }
        for (const key of url.searchParams.keys()) {
          if (!ALLOWED_EXTENSIONS_QUERY_KEYS.has(key)) {
            fail(400, 'unknown query parameter')
          }
        }
        if (url.searchParams.getAll('presetId').length > 1) {
          fail(400, 'duplicate query parameter')
        }

        await ensureCatalogReady()

        const domainModes = getDomainModes()
        const quickTasksByPreset = getQuickTasksByPreset()
        const enrichedExtensions = publicExtensions.map(enrichPublicExtensionWithDatasetStatus)

        const rawPresetId = url.searchParams.get('presetId')
        if (rawPresetId !== null && rawPresetId.trim() !== '') {
          const presetId = rawPresetId.trim()
          if (/[\0/\\]/.test(presetId)) {
            fail(400, 'invalid presetId')
          }
          const matched = domainModes.find((dm) => dm.presetId === presetId) ?? null
          return send(res, 200, {
            extensions: matched ? enrichedExtensions.filter((e) => e.id === matched.packId) : [],
            presetId,
            isDomainMode: matched !== null,
            domainMode: matched,
            capabilities: matched ? matched.capabilities : null,
            quickTasks: matched ? matched.quickTasks : [],
            domainModes,
            quickTasksByPreset,
          })
        }

        return send(res, 200, {
          extensions: enrichedExtensions,
          domainModes,
          quickTasksByPreset,
        })
      } catch (error) {
        if (error instanceof HostRouteError) {
          return send(res, error.status, { error: error.message }, error.headers)
        }
        return send(res, 500, { error: 'extensions metadata unavailable' })
      }
    }

    const bundleHandler = async (req, res) => {
      try {
        fence(req, trusted, { allowedMethods: ['GET', 'HEAD'] })
        let pathname
        try {
          pathname = new URL(req.url ?? '', 'http://localhost').pathname
        } catch {
          fail(400, 'invalid request URL')
        }
        if (!pathname.startsWith(packPrefix)) fail(404, 'not found')
        const rest = pathname.slice(packPrefix.length)
        if (rest.includes('..') || rest.includes('\\')) fail(403, 'path traversal rejected')
        const match = /^([^/]+)\/extension\.mjs$/.exec(rest)
        if (!match) fail(404, 'not found')
        const packId = match[1]
        if (!PACK_ID_RE.test(packId)) fail(400, 'invalid domain pack id')

        await ensureCatalogReady()

        const bundlePath = bundlePathByPackId.get(packId)
        if (!bundlePath) fail(404, 'domain extension not found')

        let lst
        try {
          lst = await lstat(bundlePath)
        } catch (error) {
          if (error?.code === 'ENOENT') fail(404, 'domain extension bundle not built')
          throw error
        }
        if (lst.isSymbolicLink() || !lst.isFile()) {
          fail(403, 'domain extension bundle must be a regular file')
        }
        const st = await stat(bundlePath)
        if (!st.isFile()) fail(403, 'domain extension bundle must be a regular file')
        const body = await readFile(bundlePath)
        res.writeHead(200, {
          'content-type': 'text/javascript; charset=utf-8',
          'content-length': body.length,
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
        })
        res.end(req.method === 'HEAD' ? undefined : body)
      } catch (error) {
        if (error instanceof HostRouteError) {
          return send(res, error.status, { error: error.message }, error.headers)
        }
        return send(res, 500, { error: 'domain extension unavailable' })
      }
    }

    const disabledIdsFromConfig = new Set(
      Array.isArray(effectiveConfig.disabledDomainPackIds)
        ? effectiveConfig.disabledDomainPackIds
            .filter((id) => typeof id === 'string' && id.trim())
            .map((id) => id.trim())
        : [],
    )

    const confinedAssetResolver = createConfinedAssetResolver({
      isSafeMode: () => Boolean(effectiveConfig.safeMode),
      lookupPack: async (packId) => {
        await ensureCatalogReady()
        const disabledState = disabledPackStates.get(packId)
        if (disabledState) {
          return {
            disabled: true,
            safeMode: Boolean(disabledState.safeMode),
            status: disabledState.status || 'disabled',
          }
        }
        if (disabledIdsFromConfig.has(packId)) {
          return { disabled: true, status: 'disabled' }
        }
        const pack = byPackId.get(packId)
        if (!pack) return null
        return {
          status: 'ready',
          versionDir: pack.packVersionDir || null,
          declaredDatasetSlots: pack.declaredDatasetSlots,
          lookupDatasetSlot: (slotId) => {
            const bindings = bindingsGetter(packId)
            return bindings && Object.hasOwn(bindings, slotId) ? bindings[slotId] : null
          },
        }
      },
      lookupWorkspaceRoot: async (workspaceId) => {
        if (typeof effectiveConfig.resolveWorkspaceRootById === 'function') {
          const resolvedWs = await effectiveConfig.resolveWorkspaceRootById(workspaceId)
          return typeof resolvedWs === 'string' && resolvedWs.trim() ? resolvedWs.trim() : null
        }
        const registry = safeService(effectiveConfig.ctx ?? boundRootCtx, 'workspaceRegistry')
        const ws = typeof registry?.get === 'function' ? registry.get(workspaceId) : null
        return typeof ws?.path === 'string' && ws.path.trim() ? ws.path.trim() : null
      },
    })

    const confinedAssetHandler = async (req, res) => {
      const headOnly = req.method === 'HEAD'
      let result
      try {
        const host = assertTrustedRequestHost(req, trusted)
        const protocol = req.socket?.encrypted ? 'https:' : 'http:'
        const expectedSameOrigin = `${protocol}//${host.host}`
        result = await confinedAssetResolver.resolve({
          method: req.method,
          rawUrl: req.url ?? '',
          origin: req.headers?.origin,
          referer: req.headers?.referer,
          expectedSameOrigin,
        })
      } catch (error) {
        if (error instanceof HostRouteError) {
          result = buildConfinedAssetErrorResponse({
            status: error.status,
            reason: 'untrusted_host',
            error: error.message,
            headOnly,
            extraHeaders: error.headers,
          })
        } else {
          result = buildConfinedAssetErrorResponse({
            status: 500,
            reason: 'confined_asset_unavailable',
            error: 'confined asset unavailable',
            headOnly,
          })
        }
      }
      res.writeHead(result.status, result.headers)
      res.end(result.body ?? undefined)
    }

    return { metadataHandler, bundleHandler, confinedAssetHandler }
  }

  function registerExtensionsRoutes(ctx, overrideConfig = {}) {
    const webServer = safeService(ctx, 'webServer')
    if (!webServer || typeof webServer.register !== 'function') {
      return () => {}
    }
    const effectiveConfig = { ...config, ...overrideConfig, ctx }
    const prefix = normalizeMountPrefix(effectiveConfig.mountPrefix)
    const { metadataHandler, bundleHandler, confinedAssetHandler } = createExtensionsHandlers(effectiveConfig)
    const mount = () => {
      const offMeta = webServer.register({
        kind: 'exact',
        path: `${prefix}/api/workbench/extensions`,
        handler: metadataHandler,
      })
      const offBundle = webServer.register({
        kind: 'prefix',
        path: `${prefix}/domain-packs`,
        handler: bundleHandler,
      })
      const offConfined = webServer.register({
        kind: 'prefix',
        path: '/domain-packs',
        handler: confinedAssetHandler,
      })
      return () => {
        offConfined?.()
        offBundle?.()
        offMeta?.()
      }
    }
    if (typeof ctx?.effect === 'function') {
      return ctx.effect(mount, 'workbench domain extensions')
    }
    return mount()
  }

  function dispose() {
    bridgeDetacher?.()
    bridgeDetacher = null
    activeRuntimesById.delete(runtimeId)
    if (boundRootCtx && activeRuntimesByRootCtx.get(boundRootCtx) === runtime) {
      activeRuntimesByRootCtx.delete(boundRootCtx)
    }
    boundRootCtx = null
    dynamicSkillMountingService = null
    sidecarListeners.clear()
    sidecarEndpoints.clear()
    packBindings.clear()
    resetCatalogState()
    catalogLoaded = false
  }

  const runtime = {
    runtimeId,
    workflowHooks,
    loadCatalog,
    loadCatalogSync,
    getPackEntry,
    getDomainModeEntryByPresetId,
    getDomainModes,
    getQuickTasksForPreset,
    getQuickTasksByPreset,
    getMcpServersForPreset,
    getAllMcpServers,
    getDomainSkillIndexForPreset,
    getGlobalNonDomainModeSkills,
    getRawGlobalNonDomainModeSkillEntries,
    getAllRegisteredDomainSkills,
    getReportPresets,
    getStageActions,
    getStageViews,
    getPublicExtensions: () => [...publicExtensions],
    getSidecarEndpoint,
    getSidecarEndpointsView: () => ({
      get: (packId) => getSidecarEndpoint(packId),
    }),
    updateSidecarEndpoint,
    subscribeSidecarEndpoint,
    setPackBindings,
    getBindingsForPack,
    createPhytorySidecarsService,
    registerPhytorySidecars,
    attachHostSidecarBridge,
    bindContext,
    setDynamicSkillMountingService: (service) => {
      dynamicSkillMountingService = service ?? null
    },
    getDynamicSkillMountingService: () => dynamicSkillMountingService,
    registerDomainModePresets,
    registerGlobalDomainPackSkillProvider,
    createExtensionsHandlers,
    registerExtensionsRoutes,
    dispose,
  }

  activeRuntimesById.set(runtimeId, runtime)
  return runtime
}
