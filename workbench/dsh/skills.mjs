/**
 * Host-side metadata-driven skills discovery & `user-only` invocation guard (Spec #33, Ticket #37).
 *
 * Serves:
 *   - `GET  /thoughtdag/api/skills?workspaceId=<id>&sessionId=<id>`
 *       Returns metadata-enriched discovered skills, the visible full Phytory Skills catalog
 *       (24 methodology + 5 research-action + domain extensions), and detected workspace signals.
 */
import {
  buildEffectiveSkillsCatalog,
  filterVisibleCatalogSkills,
  getPhytorySkillMetadata,
} from '../../packages/workbench-protocols/src/phytory-skills-catalog.mjs'
import {
  HostRouteError,
  detectGitWorkspaceSignals,
  failHostRoute as fail,
  fence,
  inferSkillSource,
  resolveWorkspaceCwd,
  safeService,
  sendJson as send,
} from './host-utils.mjs'

export { detectGitWorkspaceSignals as detectWorkspaceSignals }

const ALLOWED_QUERY_KEYS = new Set(['workspaceId', 'sessionId', 'agentPreset'])

function validateOptionalId(value, name) {
  if (value === null || value === undefined || value === '') return undefined
  const trimmed = String(value).trim()
  if (!trimmed || /[\0/\\]/.test(trimmed)) {
    fail(400, `invalid ${name}`)
  }
  return trimmed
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

export function createSkillsHandler(ctx, config = {}) {
  const trusted = new Set([
    'localhost',
    '127.0.0.1',
    '[::1]',
    ...(config.trustedHosts ?? []).map(item => String(item).toLowerCase()),
  ])
  const signalDetector = typeof config.detectWorkspaceSignals === 'function'
    ? config.detectWorkspaceSignals
    : detectGitWorkspaceSignals

  const getExtensionSkills = typeof config.getExtensionSkills === 'function'
    ? config.getExtensionSkills
    : () => (Array.isArray(config.extensionSkills) ? config.extensionSkills : [])

  const collectExtensionSkills = () => {
    const seen = new Set()
    const out = []
    for (const item of getExtensionSkills() ?? []) {
      if (!item || typeof item.name !== 'string' || seen.has(item.name)) continue
      seen.add(item.name)
      out.push(item)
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
      const cwd = resolveWorkspaceCwd(ctx, {
        sessionId,
        workspaceId,
        defaultCwd: config?.defaultCwd,
        fallbackToProcessCwd: true,
      })
      const workspaceSignals = signalDetector(cwd)
      const extensionSkills = collectExtensionSkills()
      const extensionSkillByName = new Map(extensionSkills.map(item => [item.name, item]))
      const catalog = buildEffectiveSkillsCatalog({ workspaceSignals, extensionSkills })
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
        const extMeta = extensionSkillByName.get(name)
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
        const isDynamicSkill = extMeta?.skillMounting === 'dynamic' || skill.skillMounting === 'dynamic'
        const modelInvocable = baseMeta
          ? visibleMeta.invocationPolicy === 'composable'
          : isDynamicSkill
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
            ...(visibleMeta.presetId ? { presetId: visibleMeta.presetId } : {}),
            ...(visibleMeta.skillMounting ? { skillMounting: visibleMeta.skillMounting } : {}),
            ...(visibleMeta.group ? { group: visibleMeta.group } : {}),
            ...(visibleMeta.groupLabel ? { groupLabel: visibleMeta.groupLabel } : {}),
            ...(visibleMeta.routeSummary ? { routeSummary: visibleMeta.routeSummary } : {}),
          } : {
            invocationPolicy,
          }),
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
  const handler = createSkillsHandler(ctx, config)
  const mount = () => {
    const d1 = webServer.register({ kind: 'exact', path, handler })
    return () => {
      if (typeof d1 === 'function') d1()
    }
  }
  if (typeof ctx?.effect === 'function') {
    return ctx.effect(mount, 'workbench skills discovery')
  }
  return mount()
}
