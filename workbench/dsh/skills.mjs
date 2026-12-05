/**
 * Host-side metadata-driven skills discovery & `user-only` invocation guard (Spec #33, Ticket #37).
 *
 * Serves:
 *   - `GET  /thoughtdag/api/skills?workspaceId=<id>&sessionId=<id>`
 *       Returns metadata-enriched discovered skills, the visible full Phytory Skills catalog
 *       (24 methodology + 5 research-action + domain extensions), and detected workspace signals.
 *   - `POST /thoughtdag/api/skills/check-invocation`
 *       Enforces the `user-only` redline so other skills or subagents cannot silently invoke
 *       user-only skills.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import {
  assertSkillInvocationAllowed,
  buildEffectiveSkillsCatalog,
  filterVisibleCatalogSkills,
  getPhytorySkillMetadata,
} from '../../packages/workbench-protocols/src/phytory-skills-catalog.mjs'
import {
  HostRouteError,
  failHostRoute as fail,
  fence,
  inferSkillSource,
  readJsonBody as readHostJsonBody,
  safeService,
  sendJson as send,
} from './host-utils.mjs'
import { getSharedPackBindingsForPack } from './active-tasks-registry.mjs'
import {
  getAllRegisteredDomainSkills,
  getDomainSkillIndexForPreset,
  getGlobalNonDomainModeSkills,
} from './domain-skill-registry.mjs'

const ALLOWED_QUERY_KEYS = new Set(['workspaceId', 'sessionId', 'agentPreset'])
const MAX_JSON_BODY = 64 * 1024

/**
 * Detect whether the workspace is backed by Git.
 */
export function detectWorkspaceSignals(cwd) {
  if (typeof cwd !== 'string' || !cwd.trim()) return []
  const signals = []
  try {
    if (existsSync(join(cwd, '.git'))) {
      signals.push('git')
    }
  } catch { /* non-existent or unreadable cwd */ }
  return signals
}

function validateOptionalId(value, name) {
  if (value === null || value === undefined || value === '') return undefined
  const trimmed = String(value).trim()
  if (!trimmed || /[\0/\\]/.test(trimmed)) {
    fail(400, `invalid ${name}`)
  }
  return trimmed
}

function resolveSessionCwd(ctx, sessionId) {
  if (!sessionId) return undefined
  const sessions = safeService(ctx, 'sessions')
  if (!sessions) return undefined

  const live = typeof sessions.get === 'function'
    ? sessions.get(sessionId)
    : typeof sessions.sessionOf === 'function'
      ? sessions.sessionOf(sessionId)
      : undefined
  const candidate = live?.cwd ?? live?.workingDirectory ?? live?.meta?.cwd
  if (typeof candidate === 'string' && candidate.trim()) {
    return candidate.trim()
  }

  if (typeof sessions.list === 'function') {
    const listed = sessions.list()
    if (Array.isArray(listed)) {
      const match = listed.find(item => item && item.id === sessionId)
      const listCwd = match?.cwd ?? match?.workingDirectory ?? match?.meta?.cwd
      if (typeof listCwd === 'string' && listCwd.trim()) return listCwd.trim()
    }
  }
  return undefined
}

function resolveWorkspaceCwd(ctx, workspaceId) {
  if (!workspaceId) return undefined
  const registry = safeService(ctx, 'workspaceRegistry')
  if (!registry || typeof registry.get !== 'function') return undefined
  const workspace = registry.get(workspaceId)
  if (typeof workspace?.path === 'string' && workspace.path.trim()) {
    return workspace.path.trim()
  }
  return undefined
}

function resolveCwd(ctx, config, { sessionId, workspaceId }) {
  const fromSession = resolveSessionCwd(ctx, sessionId)
  if (fromSession) return fromSession

  const fromWorkspace = resolveWorkspaceCwd(ctx, workspaceId)
  if (fromWorkspace) return fromWorkspace

  const workingDir = safeService(ctx, 'workingDirectory')
  if (typeof workingDir?.defaultDirectory === 'string' && workingDir.defaultDirectory.trim()) {
    return workingDir.defaultDirectory.trim()
  }
  if (typeof config?.defaultCwd === 'string' && config.defaultCwd.trim()) {
    return config.defaultCwd.trim()
  }
  return process.cwd()
}

async function disposeLease(lease) {
  if (!lease || typeof lease !== 'object') return
  try {
    if (typeof lease[Symbol.asyncDispose] === 'function') {
      await lease[Symbol.asyncDispose]()
    } else if (typeof lease[Symbol.dispose] === 'function') {
      lease[Symbol.dispose]()
    } else if (typeof lease.dispose === 'function') {
      await lease.dispose()
    }
  } catch { /* best-effort cleanup */ }
}

function resolveEffectivePreset(ctx, { sessionId, agentPreset }) {
  if (agentPreset) return agentPreset
  const agents = safeService(ctx, 'agents')
  const presets = safeService(ctx, 'agentPresets')
  const live = sessionId && typeof agents?.get === 'function' ? agents.get(sessionId) : undefined
  if (live && typeof presets?.composedPreset === 'function') {
    const composed = presets.composedPreset(live.ctx ?? live)
    if (typeof composed === 'string' && composed.trim()) return composed.trim()
  }
  if (typeof presets?.defaultId === 'string' && presets.defaultId.trim()) {
    return presets.defaultId.trim()
  }
  return 'standard'
}

async function listSkillsForContext(ctx, config, { cwd, sessionId, agentPreset }) {
  const agents = safeService(ctx, 'agents')
  const presets = safeService(ctx, 'agentPresets')
  const live = sessionId && typeof agents?.get === 'function' ? agents.get(sessionId) : undefined

  const skillRegistry = config.skillRegistry
    ?? (live && typeof presets?.serviceFor === 'function' ? presets.serviceFor(live, 'skills') : undefined)
    ?? safeService(ctx, 'skills')
  if (!skillRegistry || typeof skillRegistry.list !== 'function') {
    return []
  }

  const normalizeRaw = raw => (Array.isArray(raw) ? raw : Array.isArray(raw?.skills) ? raw.skills : [])

  if (live !== undefined && !agentPreset) {
    const entries = normalizeRaw(await skillRegistry.list({ cwd, scope: live }))
    if (entries.length > 0) return entries
  }

  if (presets && typeof presets.acquireScope === 'function') {
    // When an explicit agentPreset is requested (e.g. Domain Mode or standard), query that exact preset scope.
    const presetCandidates = agentPreset ? [agentPreset] : [undefined, 'standard']
    for (const presetId of presetCandidates) {
      let lease
      try {
        lease = await presets.acquireScope(presetId)
        const scope = lease?.key
        const entries = normalizeRaw(await skillRegistry.list(scope !== undefined ? { cwd, scope } : { cwd }))
        if (entries.length > 0 || agentPreset) return entries
      } catch {
        // try next preset candidate
      } finally {
        await disposeLease(lease)
      }
    }
  }

  return normalizeRaw(await skillRegistry.list({ cwd }))
}

const readJsonBody = req => readHostJsonBody(req, {
  maxBytes: MAX_JSON_BODY,
  messages: {
    tooLarge: 'request body too large',
    invalidJson: 'invalid JSON body',
    objectRequired: 'request body must be a JSON object',
  },
})

export function checkSkillInvocationPolicy({ targetSkill, callerSkill = null, invokedBy = 'user', domainSkills = [] }) {
  const catalog = buildEffectiveSkillsCatalog({
    workspaceSignals: ['typescript', 'git'],
    domainSkills,
    includeHidden: true,
  })
  return assertSkillInvocationAllowed({
    targetSkill,
    callerSkill,
    invokedBy,
    catalog,
  })
}

export function createSkillsHandler(ctx, config = {}) {
  const trusted = new Set([
    'localhost',
    '127.0.0.1',
    '[::1]',
    ...(config.trustedHosts ?? []).map(item => String(item).toLowerCase()),
  ])
  const signalDetector = typeof config.detectWorkspaceSignals === 'function'
    ? config.detectWorkspaceSignals
    : detectWorkspaceSignals
  const getBindingsForPack = (packId) => {
    if (config.domainPackBindings && typeof config.domainPackBindings === 'object' && Object.hasOwn(config.domainPackBindings, packId)) {
      return config.domainPackBindings[packId] || {}
    }
    const sidecarsSvc = safeService(ctx, 'phytorySidecars')
    if (sidecarsSvc && typeof sidecarsSvc.getBindings === 'function') {
      return sidecarsSvc.getBindings(packId)
    }
    return getSharedPackBindingsForPack(packId)
  }

  const getCustomDomainSkills = typeof config.getDomainSkills === 'function'
    ? config.getDomainSkills
    : () => (Array.isArray(config.domainSkills) ? config.domainSkills : [])

  const getCheckInvocationDomainSkills = () => {
    const seen = new Set()
    const out = []
    for (const item of [...getCustomDomainSkills(), ...getAllRegisteredDomainSkills()]) {
      if (!item || typeof item.name !== 'string' || seen.has(item.name)) continue
      seen.add(item.name)
      out.push(item)
    }
    return out
  }

  const getScopedDomainSkills = ({ workspaceSignals, effectivePreset }) => {
    const seen = new Set()
    const out = []
    const runtimePresetSkills = getDomainSkillIndexForPreset(effectivePreset, {
      workspaceSignals,
      getBindingsForPack,
      includeUnreadyDatasets: true,
    })
    const runtimeGlobalSkills = getGlobalNonDomainModeSkills({
      workspaceSignals,
      getBindingsForPack,
      includeUnreadyDatasets: true,
    })
    for (const raw of [...getCustomDomainSkills(), ...runtimeGlobalSkills, ...runtimePresetSkills]) {
      if (!raw || typeof raw.name !== 'string' || seen.has(raw.name)) continue
      seen.add(raw.name)
      out.push({
        ...raw,
        domainPackId: raw.domainPackId ?? raw.packId,
        disabled: raw.datasetReady === false ? true : raw.disabled,
      })
    }
    return out
  }

  return async function handleSkills(req, res) {
    try {
      let url
      try {
        url = new URL(req.url ?? '', 'http://localhost')
      } catch {
        fail(400, 'invalid request URL')
      }

      if (url.pathname.endsWith('/check-invocation')) {
        fence(req, trusted, { allowedMethods: ['POST'], requireOriginForNonGet: true })
        const body = await readJsonBody(req)
        const result = checkSkillInvocationPolicy({
          targetSkill: body.targetSkill,
          callerSkill: body.callerSkill ?? null,
          invokedBy: body.invokedBy ?? 'skill',
          domainSkills: getCheckInvocationDomainSkills(),
        })
        return send(res, result.allowed ? 200 : 403, result)
      }

      fence(req, trusted, { allowedMethods: ['GET'] })
      for (const key of url.searchParams.keys()) {
        if (!ALLOWED_QUERY_KEYS.has(key)) {
          fail(400, 'unknown query parameter')
        }
      }
      if (
        url.searchParams.getAll('workspaceId').length > 1 ||
        url.searchParams.getAll('sessionId').length > 1 ||
        url.searchParams.getAll('agentPreset').length > 1
      ) {
        fail(400, 'duplicate query parameter')
      }

      const workspaceId = validateOptionalId(url.searchParams.get('workspaceId'), 'workspaceId')
      const sessionId = validateOptionalId(url.searchParams.get('sessionId'), 'sessionId')
      const agentPreset = validateOptionalId(url.searchParams.get('agentPreset'), 'agentPreset')
      const cwd = resolveCwd(ctx, config, { sessionId, workspaceId })
      const workspaceSignals = signalDetector(cwd)
      const effectivePreset = resolveEffectivePreset(ctx, { sessionId, agentPreset })
      const domainSkills = getScopedDomainSkills({ workspaceSignals, effectivePreset })
      const domainSkillByName = new Map(domainSkills.map(item => [item.name, item]))
      const catalog = buildEffectiveSkillsCatalog({ workspaceSignals, domainSkills })
      const catalogByName = new Map(catalog.map(item => [item.name, item]))

      const entries = await listSkillsForContext(ctx, config, { cwd, sessionId, agentPreset })
      const discovered = []
      const seenDiscoveredNames = new Set()
      for (const skill of entries) {
        if (!skill || typeof skill.name !== 'string' || !skill.name.trim()) continue
        if (skill.invocation?.userInvocable === false || skill.userInvocable === false) continue
        const name = skill.name.trim()
        const baseMeta = getPhytorySkillMetadata(name)
        const visibleMeta = catalogByName.get(name)
        const domainMeta = domainSkillByName.get(name)
        // If this skill is in the Phytory metadata catalog with unmet workspace signals or hiddenFromMenu, omit it
        if (baseMeta && !visibleMeta) continue

        const path = typeof skill.path === 'string' && skill.path
          ? skill.path
          : (skill.resourceBase?.kind === 'directory' && typeof skill.resourceBase.path === 'string'
            ? skill.resourceBase.path
            : undefined)
        const source = typeof skill.source === 'string' && skill.source
          ? skill.source
          : inferSkillSource(path)
        const isDynamicDomainSkill = domainMeta?.skillMounting === 'dynamic'
        const modelInvocable = baseMeta
          ? visibleMeta.invocationPolicy === 'composable'
          : isDynamicDomainSkill
            ? false
            : domainMeta?.datasetReady === false
              ? false
              : typeof skill.invocation?.modelInvocable === 'boolean'
                ? skill.invocation.modelInvocable
                : typeof skill.modelInvocable === 'boolean'
                  ? skill.modelInvocable
                  : (visibleMeta ? visibleMeta.invocationPolicy === 'composable' : true)
        const invocationPolicy = visibleMeta?.invocationPolicy
          ?? (modelInvocable ? 'composable' : 'user-only')

        seenDiscoveredNames.add(name)
        discovered.push({
          name,
          description: typeof skill.description === 'string' && skill.description
            ? skill.description
            : (visibleMeta?.description ?? ''),
          source,
          ...(path !== undefined ? { path } : {}),
          modelInvocable,
          ...(visibleMeta ? {
            role: visibleMeta.role,
            invocationPolicy,
            category: visibleMeta.category,
            titleZh: visibleMeta.titleZh,
            ...(visibleMeta.workItemTargetKind ? { workItemTargetKind: visibleMeta.workItemTargetKind } : {}),
            ...(visibleMeta.domainPackId ? { domainPackId: visibleMeta.domainPackId } : {}),
            ...(visibleMeta.presetId ? { presetId: visibleMeta.presetId } : {}),
            ...(visibleMeta.skillMounting ? { skillMounting: visibleMeta.skillMounting } : {}),
            ...(visibleMeta.group ? { group: visibleMeta.group } : {}),
            ...(visibleMeta.groupLabel ? { groupLabel: visibleMeta.groupLabel } : {}),
            ...(visibleMeta.routeSummary ? { routeSummary: visibleMeta.routeSummary } : {}),
            ...(Array.isArray(visibleMeta.requiredDatasetSlots) && visibleMeta.requiredDatasetSlots.length > 0
              ? { requiredDatasetSlots: [...visibleMeta.requiredDatasetSlots] }
              : {}),
            ...(typeof visibleMeta.datasetReady === 'boolean' ? { datasetReady: visibleMeta.datasetReady } : {}),
            ...(visibleMeta.datasetReady === false ? { disabled: true } : {}),
            ...(Array.isArray(visibleMeta.missingDatasetSlots) && visibleMeta.missingDatasetSlots.length > 0
              ? { missingDatasetSlots: [...visibleMeta.missingDatasetSlots] }
              : {}),
            ...(visibleMeta.guidanceRoute ? { guidanceRoute: visibleMeta.guidanceRoute } : {}),
          } : {
            invocationPolicy,
          }),
        })
      }

      // Dual-tier user-side visibility: dataset-unready domain skills are hidden on the
      // model/SkillProvider side, yet remain visible (disabled with settings guidance) in `/`.
      for (const domainSkill of domainSkills) {
        if (seenDiscoveredNames.has(domainSkill.name)) continue
        if (domainSkill.datasetReady !== false) continue
        const visibleMeta = catalogByName.get(domainSkill.name)
        if (!visibleMeta) continue
        seenDiscoveredNames.add(domainSkill.name)
        discovered.push({
          name: domainSkill.name,
          description: visibleMeta.description,
          source: `domain-pack:${visibleMeta.domainPackId || domainSkill.packId || 'unknown'}`,
          modelInvocable: false,
          role: visibleMeta.role,
          invocationPolicy: visibleMeta.invocationPolicy,
          category: visibleMeta.category,
          titleZh: visibleMeta.titleZh,
          ...(visibleMeta.domainPackId ? { domainPackId: visibleMeta.domainPackId } : {}),
          ...(visibleMeta.presetId ? { presetId: visibleMeta.presetId } : {}),
          ...(visibleMeta.skillMounting ? { skillMounting: visibleMeta.skillMounting } : {}),
          ...(visibleMeta.group ? { group: visibleMeta.group } : {}),
          ...(visibleMeta.groupLabel ? { groupLabel: visibleMeta.groupLabel } : {}),
          ...(visibleMeta.routeSummary ? { routeSummary: visibleMeta.routeSummary } : {}),
          requiredDatasetSlots: [...(visibleMeta.requiredDatasetSlots ?? [])],
          datasetReady: false,
          disabled: true,
          missingDatasetSlots: [...(visibleMeta.missingDatasetSlots ?? [])],
          guidanceRoute: visibleMeta.guidanceRoute ?? 'settings',
        })
      }

      const filteredSkills = filterVisibleCatalogSkills(discovered, { workspaceSignals })
      return send(res, 200, {
        skills: filteredSkills,
        catalog,
        workspaceSignals,
      })
    } catch (error) {
      if (error instanceof HostRouteError) {
        return send(res, error.status, { error: error.message }, error.headers)
      }
      return send(res, 500, { error: 'skills discovery failed' })
    }
  }
}

export function registerSkillsRoutes(ctx, config = {}) {
  const webServer = safeService(ctx, 'webServer')
  if (!webServer || typeof webServer.register !== 'function') {
    return () => {}
  }
  const prefix = (config.mountPrefix ?? '/thoughtdag').replace(/\/+$/, '')
  const path = `${prefix}/api/skills`
  const checkPath = `${prefix}/api/skills/check-invocation`
  const handler = createSkillsHandler(ctx, config)
  const mount = () => {
    const d1 = webServer.register({ kind: 'exact', path, handler })
    const d2 = webServer.register({ kind: 'exact', path: checkPath, handler })
    return () => {
      if (typeof d2 === 'function') d2()
      if (typeof d1 === 'function') d1()
    }
  }
  if (typeof ctx?.effect === 'function') {
    return ctx.effect(mount, 'workbench skills discovery')
  }
  return mount()
}
