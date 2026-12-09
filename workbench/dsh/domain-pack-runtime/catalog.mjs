/**
 * Domain Pack Catalog Ingestion, Projection & ADR-0018 Lazy Disk Index Loader.
 *
 * Delegates canonical MCP activation, dataset slot extraction, public `domainMode`
 * stripping, and public extension metadata projection to
 * `packages/workbench-protocols/src/domain-pack-projection.mjs` while retaining
 * hardened confined disk index reads (`SYMLINK_POLICIES.REJECT_ALL`) and defensive
 * normalization of unvalidated synthetic inputs.
 */
import { dirname, isAbsolute, resolve, sep } from 'node:path'
import { CONFINED_ASSET_DISABLED_PACK_STATUSES } from '../../../packages/workbench-protocols/src/confined-asset-resolver.mjs'
import {
  DOMAIN_INDEX_MAX_BYTES,
  DOMAIN_SKILL_MAX_ROUTE_SUMMARY_CHARS,
  computeDomainModeStaticCapabilities,
  evaluateSkillDatasetReadiness,
  validateDomainModeConfig,
  validateDomainPackQuickTasksIndex,
  validateDomainPackSkillsIndex,
} from '../../../packages/workbench-protocols/src/domain-mode-contract.mjs'
import {
  BUILTIN_DOMAIN_PRESET_IDS,
  DOMAIN_PACK_ID_RE,
  extractDeclaredAndRequiredDatasetSlots,
  extractValidatedReportPresets,
  extractValidatedStageActions,
  extractValidatedStageViews,
  projectPublicDomainModeSummary,
  projectPublicExtensionMetadata,
  projectRuntimeMcpServer,
} from '../../../packages/workbench-protocols/src/domain-pack-projection.mjs'
import {
  SYMLINK_POLICIES,
  readConfinedFile,
  resolveConfinedPath,
} from '../../../packages/workbench-protocols/src/hardened-local-fs.mjs'
import { validateWorkflowHooks } from '../../../packages/workbench-protocols/src/workflow-hooks-contract.mjs'
import { isPlainObject } from '../host-utils.mjs'

const DISABLED_PACK_STATUS_SET = new Set(CONFINED_ASSET_DISABLED_PACK_STATUSES)
const BUILTIN_PRESET_IDS = new Set(BUILTIN_DOMAIN_PRESET_IDS)

export function collectInlineDomainReportPresets(extraDomainExtensions = []) {
  const seen = new Set()
  const out = []
  if (!Array.isArray(extraDomainExtensions)) return out
  for (const item of extraDomainExtensions) {
    if (!isPlainObject(item) || typeof item.id !== 'string' || !DOMAIN_PACK_ID_RE.test(item.id)) continue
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
    if (!isPlainObject(item) || typeof item.id !== 'string' || !DOMAIN_PACK_ID_RE.test(item.id)) continue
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
    if (!isPlainObject(item) || typeof item.id !== 'string' || !DOMAIN_PACK_ID_RE.test(item.id)) continue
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

export function matchesWorkspaceSignals(entry, signalSet) {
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

/**
 * Create an isolated Domain Pack catalog store supporting single-pass validation,
 * ADR-0018 lazy disk index loading, and read-only projections.
 */
export function createDomainPackCatalog({
  config = {},
  workflowHooks,
  getBindingsForPack,
} = {}) {
  const byPackId = new Map()
  const disabledPackStates = new Map()
  const byPresetId = new Map()
  const globalNonDomainPackIds = new Set()
  const publicExtensions = []
  const bundlePathByPackId = new Map()
  let catalogLoaded = false

  function resetCatalogState() {
    byPackId.clear()
    disabledPackStates.clear()
    byPresetId.clear()
    globalNonDomainPackIds.clear()
    publicExtensions.length = 0
    bundlePathByPackId.clear()
    workflowHooks?.clear?.()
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

  function ingestPackRecord(item, { realVersionDir, rawSkillsPayload, rawQuickTasksPayload }) {
    if (!isPlainObject(item) || typeof item.id !== 'string' || !DOMAIN_PACK_ID_RE.test(item.id)) return null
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
      workflowHooks?.registerValidatedHooks?.(packId, packName, validatedHooks)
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
      .map((srv) =>
        projectRuntimeMcpServer(srv, {
          packId,
          presetId: domainMode?.presetId ?? null,
          packVersionDir: realVersionDir,
          includeHostContext: true,
        }),
      )
      .filter(Boolean)

    const skillMounting = domainMode ? domainMode.skillMounting : 'static'
    const hostSkills = normalizeHostSkillEntries({
      packId,
      presetId: domainMode?.presetId ?? null,
      skillMounting,
      packVersionDir: realVersionDir,
      skills: validatedSkills,
    })

    const computedCapabilities = computeDomainModeStaticCapabilities({
      skillMounting,
      skills: validatedSkills,
      quickTasks: validatedQuickTasks,
      mcpServers,
    })

    const publicMeta = projectPublicExtensionMetadata(item, {
      packId,
      requirePackIdPattern: true,
      validatedDomainMode: domainMode,
      validatedSkills,
      validatedQuickTasks,
      mcpServers,
      validatedReportPresets: reportPresets,
      validatedStageActions: stageActions,
      validatedStageViews: stageViews,
      validatedWorkflowHooks: validatedHooks,
      ledgerRoutesObjectsOnly: false,
      includeEmptyBaseFields: true,
      includeDatasetSlots: false,
    })

    const bundlePath = typeof item.extensionBundlePath === 'string' && !item.extensionBundlePath.includes('\0')
      ? item.extensionBundlePath
      : null

    const extractedSlots = extractDeclaredAndRequiredDatasetSlots(item)
    const declaredDatasetSlots = new Set(extractedSlots.declaredDatasetSlots)
    const requiredDatasetSlots = new Set(extractedSlots.requiredDatasetSlots)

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

  async function loadCatalog(rawExtensions = config.domainExtensions) {
    resetCatalogState()
    const loaded = []
    if (Array.isArray(rawExtensions)) {
      for (const item of rawExtensions) {
        if (!isPlainObject(item) || typeof item.id !== 'string' || !DOMAIN_PACK_ID_RE.test(item.id)) continue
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

  function loadCatalogSync(rawExtensions = config.domainExtensions) {
    resetCatalogState()
    const loaded = []
    if (Array.isArray(rawExtensions)) {
      for (const item of rawExtensions) {
        if (!isPlainObject(item) || typeof item.id !== 'string' || !DOMAIN_PACK_ID_RE.test(item.id)) continue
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

  function getDisabledPackState(packId) {
    if (typeof packId !== 'string' || !packId.trim()) return null
    return disabledPackStates.get(packId.trim()) ?? null
  }

  function getBundlePath(packId) {
    if (typeof packId !== 'string' || !packId.trim()) return null
    return bundlePathByPackId.get(packId.trim()) ?? null
  }

  function getDomainModeEntryByPresetId(presetId) {
    if (typeof presetId !== 'string' || !presetId.trim()) return null
    const clean = presetId.trim()
    if (BUILTIN_PRESET_IDS.has(clean)) return null
    return byPresetId.get(clean) ?? null
  }

  function getDomainModes() {
    const list = [...byPresetId.values()]
      .map((record) =>
        projectPublicDomainModeSummary({
          packId: record.packId,
          packName: record.packName,
          domainMode: record.domainMode,
          capabilities: record.capabilities,
          quickTasks: record.quickTasks,
        }),
      )
      .filter(Boolean)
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

  function dispose() {
    resetCatalogState()
    catalogLoaded = false
  }

  return {
    isLoaded: () => catalogLoaded,
    loadCatalog,
    loadCatalogSync,
    getPackEntry,
    getDisabledPackState,
    getBundlePath,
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
    dispose,
  }
}
