/**
 * Host-side runtime registry and zero-copy `domain-packs` SkillProvider for
 * Domain Mode packs (ADR-0017 / ADR-0018 / ADR-0019).
 *
 * Single source of truth consumed by:
 *   - `workbench/dsh/domain-mode-scope-plugin.mjs` (isolated preset SkillProvider)
 *   - `workbench/dsh/domain-presets.mjs` (agentPreset registration & `/api/domain-extensions`)
 *   - `workbench/dsh/skills.mjs` (`GET /thoughtdag/api/skills` dual-tier gating & `check-invocation`)
 *   - `workbench/dsh/domain-extensions.mjs` (`GET /thoughtdag/api/workbench/extensions`)
 *   - Downstream dynamic skill router (#163) via `getDomainSkillIndexForPreset()`
 */
import { existsSync } from 'node:fs'
import { lstat, readFile, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve, sep } from 'node:path'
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
import { getSharedPackBindingsForPack } from './active-tasks-registry.mjs'

export const DOMAIN_PACK_SKILL_PROVIDER_NAME = 'domain-packs'
/** Matches `@deepseek-ai/dsh-skill` BUNDLED_SKILL_RANK so workspace `.dsh/skills/` (rank 100) overrides pack skills. */
export const DOMAIN_PACK_SKILL_RANK = 600

const BUILTIN_PRESET_IDS = new Set(['standard', 'ptc', 'minimal', 'cordis'])
const PACK_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/
const RUNTIME_REGISTRY_SYMBOL = Symbol.for('phytory.domainModeRuntimeRegistry')

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function getRegistryStore() {
  if (!globalThis[RUNTIME_REGISTRY_SYMBOL]) {
    globalThis[RUNTIME_REGISTRY_SYMBOL] = {
      byPackId: new Map(),
      byPresetId: new Map(),
      globalNonDomainPackIds: new Set(),
    }
  }
  return globalThis[RUNTIME_REGISTRY_SYMBOL]
}

export function clearDomainModeRuntimeRegistry() {
  const store = getRegistryStore()
  store.byPackId.clear()
  store.byPresetId.clear()
  store.globalNonDomainPackIds.clear()
}

function detectGitWorkspaceSignals(cwd) {
  if (typeof cwd !== 'string' || !cwd.trim()) return []
  const signals = []
  try {
    if (existsSync(join(cwd, '.git'))) signals.push('git')
  } catch { /* ignore */ }
  return signals
}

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
  const target = resolve(realVersionDir, cleanRel)
  if (!target.startsWith(realVersionDir + sep)) return null
  let lst
  try {
    lst = await lstat(target)
  } catch {
    return null
  }
  if (lst.isSymbolicLink() || !lst.isFile()) return null
  const realTarget = await realpath(target)
  if (!realTarget.startsWith(realVersionDir + sep)) return null
  const buf = await readFile(realTarget)
  if (buf.length > DOMAIN_INDEX_MAX_BYTES) return null
  return JSON.parse(buf.toString('utf8'))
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

/**
 * Load verified lightweight indexes (`skillsIndexPath` / `quickTasksIndexPath`) or
 * inline arrays from `config.domainExtensions` and populate the shared host registry.
 */
export async function loadAndRegisterDomainPackCatalog(domainExtensions = []) {
  const store = getRegistryStore()
  if (!Array.isArray(domainExtensions)) return []

  const loaded = []
  for (const item of domainExtensions) {
    if (!isPlainObject(item) || typeof item.id !== 'string' || !PACK_ID_RE.test(item.id)) continue
    const packId = item.id
    const packName = typeof item.name === 'string' && item.name.trim() ? item.name.trim() : packId

    let realVersionDir = null
    if (typeof item.packVersionDir === 'string' && item.packVersionDir.trim() && isAbsolute(item.packVersionDir.trim())) {
      try {
        const lst = await lstat(item.packVersionDir.trim())
        if (!lst.isSymbolicLink() && lst.isDirectory()) {
          realVersionDir = await realpath(item.packVersionDir.trim())
        }
      } catch {
        realVersionDir = null
      }
    }

    let domainMode = null
    if (isPlainObject(item.domainMode)) {
      const dmCheck = validateDomainModeConfig(item.domainMode)
      if (dmCheck.ok && !BUILTIN_PRESET_IDS.has(dmCheck.domainMode.presetId)) {
        domainMode = dmCheck.domainMode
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

    let validatedSkills = []
    if (rawSkillsPayload !== null) {
      const check = validateDomainPackSkillsIndex(rawSkillsPayload)
      if (check.ok) validatedSkills = check.skills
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
    } else if (Array.isArray(item.descriptor?.quickTasks)) {
      rawQuickTasksPayload = item.descriptor.quickTasks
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
    const capabilities = computeDomainModeStaticCapabilities({
      skillMounting,
      skills: validatedSkills,
      quickTasks: validatedQuickTasks,
      mcpServers,
    })

    const record = {
      packId,
      packName,
      packVersionDir: realVersionDir,
      domainMode,
      skills: hostSkills,
      quickTasks: validatedQuickTasks,
      mcpServers,
      capabilities,
    }

    store.byPackId.set(packId, record)
    if (domainMode) {
      store.byPresetId.set(domainMode.presetId, record)
      store.globalNonDomainPackIds.delete(packId)
    } else if (hostSkills.length > 0) {
      store.globalNonDomainPackIds.add(packId)
    }
    loaded.push(record)
  }

  return loaded
}

export function getRegisteredDomainPackEntry(packId) {
  if (typeof packId !== 'string' || !packId.trim()) return null
  return getRegistryStore().byPackId.get(packId.trim()) ?? null
}

export function getDomainModeEntryByPresetId(presetId) {
  if (typeof presetId !== 'string' || !presetId.trim()) return null
  const clean = presetId.trim()
  if (BUILTIN_PRESET_IDS.has(clean)) return null
  return getRegistryStore().byPresetId.get(clean) ?? null
}

export function getRegisteredDomainModes() {
  const store = getRegistryStore()
  const list = [...store.byPresetId.values()].map(summarizePublicDomainMode)
  list.sort((a, b) => (a.order ?? Infinity) - (b.order ?? Infinity) || a.presetId.localeCompare(b.presetId))
  return list
}

export function getQuickTasksForPreset(presetId) {
  const entry = getDomainModeEntryByPresetId(presetId)
  if (!entry) return []
  return entry.quickTasks.map((qt) => ({ ...qt }))
}

export function getRegisteredDomainMcpServersForPreset(presetId) {
  const entry = getDomainModeEntryByPresetId(presetId)
  if (!entry || !Array.isArray(entry.mcpServers)) return []
  return entry.mcpServers.map((srv) => ({ ...srv }))
}

export function getAllRegisteredDomainMcpServers() {
  const store = getRegistryStore()
  const out = []
  for (const rec of store.byPackId.values()) {
    if (!Array.isArray(rec.mcpServers)) continue
    for (const srv of rec.mcpServers) {
      out.push({ ...srv })
    }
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

function buildIndexedSkillViews(entries, { workspaceSignals = [], getBindingsForPack = getSharedPackBindingsForPack, includeUnreadyDatasets = false } = {}) {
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

/**
 * Return the host-side domain skill index for a given `presetId` (primary seam for
 * `#163` dynamic skill routing and `GET /thoughtdag/api/skills` dual-tier gating).
 * Returns `[]` for builtin presets (`standard`, `ptc`, `minimal`, `cordis`).
 */
export function getDomainSkillIndexForPreset(
  presetId,
  { workspaceSignals = [], getBindingsForPack = getSharedPackBindingsForPack, includeUnreadyDatasets = false } = {},
) {
  const record = getDomainModeEntryByPresetId(presetId)
  if (!record) return []
  return buildIndexedSkillViews(record.skills, {
    workspaceSignals,
    getBindingsForPack,
    includeUnreadyDatasets,
  })
}

export function getGlobalNonDomainModeSkills({
  workspaceSignals = [],
  getBindingsForPack = getSharedPackBindingsForPack,
  includeUnreadyDatasets = false,
} = {}) {
  const store = getRegistryStore()
  const all = []
  for (const packId of store.globalNonDomainPackIds) {
    const rec = store.byPackId.get(packId)
    if (rec) all.push(...rec.skills)
  }
  return buildIndexedSkillViews(all, {
    workspaceSignals,
    getBindingsForPack,
    includeUnreadyDatasets,
  })
}

export function getRawGlobalNonDomainModeSkillEntries() {
  const store = getRegistryStore()
  const all = []
  for (const packId of store.globalNonDomainPackIds) {
    const rec = store.byPackId.get(packId)
    if (rec) all.push(...rec.skills)
  }
  return all
}

/**
 * Return all registered domain skills across all enabled packs (used by
 * `POST /thoughtdag/api/skills/check-invocation` to strictly guard `user-only` redlines).
 */
export function getAllRegisteredDomainSkills() {
  const store = getRegistryStore()
  const out = []
  for (const rec of store.byPackId.values()) {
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

/**
 * Zero-copy read of a domain pack `SKILL.md` directly from its unpacked immutable
 * version directory (`packages/<packId>/versions/<semver>/skills/<name>/SKILL.md`),
 * enforcing non-symlink and realpath containment.
 */
export async function readZeroCopyDomainSkill(entry, { signal } = {}) {
  if (signal?.aborted) {
    throw signal.reason instanceof Error ? signal.reason : new Error('Skill read aborted')
  }
  if (!entry || typeof entry.skillPath !== 'string' || typeof entry.packVersionDir !== 'string') {
    return undefined
  }
  const realRoot = await realpath(entry.packVersionDir).catch(() => null)
  if (!realRoot) return undefined

  let lst
  try {
    lst = await lstat(entry.skillPath)
  } catch {
    return undefined
  }
  if (lst.isSymbolicLink() || !lst.isFile()) return undefined
  const realFile = await realpath(entry.skillPath).catch(() => null)
  if (!realFile || !realFile.startsWith(realRoot + sep)) return undefined

  let dirLst
  try {
    dirLst = await lstat(entry.resourceDir)
  } catch {
    return undefined
  }
  if (dirLst.isSymbolicLink() || !dirLst.isDirectory()) return undefined
  const realDir = await realpath(entry.resourceDir).catch(() => null)
  if (!realDir || !realDir.startsWith(realRoot + sep)) return undefined

  const rawText = await readFile(realFile, 'utf8')
  if (signal?.aborted) {
    throw signal.reason instanceof Error ? signal.reason : new Error('Skill read aborted')
  }
  const parsed = parseMarkdownFrontmatter(rawText)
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
    skillPath: realFile,
    resourceDir: realDir,
  }
}

/**
 * Create a generic read-only `domain-packs` SkillProvider compatible with
 * `@deepseek-ai/dsh-skill` `ctx.skills.registerProvider(...)`.
 */
export function createDomainPacksSkillProvider({
  entries = [],
  getBindingsForPack = getSharedPackBindingsForPack,
  detectSignals = detectGitWorkspaceSignals,
  providerName = DOMAIN_PACK_SKILL_PROVIDER_NAME,
  rank = DOMAIN_PACK_SKILL_RANK,
} = {}) {
  const safeEntries = Array.isArray(entries) ? entries : []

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
          bindingsCache.set(packId, typeof getBindingsForPack === 'function' ? (getBindingsForPack(packId) ?? {}) : {})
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
