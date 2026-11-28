/**
 * Host-side skills discovery route for Workbench `/` slash autocomplete (ADR 0038).
 *
 * Serves `GET /thoughtdag/api/skills?workspaceId=<id>&sessionId=<id>` so both
 * existing sessions and fresh blank root nodes (no session yet) discover skills
 * with accurate `source`, `path`, and `modelInvocable` metadata.
 */

import {
  HostRouteError,
  failHostRoute as fail,
  fence,
  inferSkillSource,
  safeService,
  sendJson as send,
} from './host-utils.mjs'

const ALLOWED_QUERY_KEYS = new Set(['workspaceId', 'sessionId'])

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

async function listSkillsForContext(ctx, config, { cwd, sessionId }) {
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

  if (live !== undefined) {
    const entries = normalizeRaw(await skillRegistry.list({ cwd, scope: live }))
    if (entries.length > 0) return entries
  }

  if (presets && typeof presets.acquireScope === 'function') {
    // Try default preset first, then 'standard' (which mounts dsh-skill-filesystem in dsh web).
    const presetCandidates = [undefined, 'standard']
    for (const presetId of presetCandidates) {
      let lease
      try {
        lease = await presets.acquireScope(presetId)
        const scope = lease?.key
        const entries = normalizeRaw(await skillRegistry.list(scope !== undefined ? { cwd, scope } : { cwd }))
        if (entries.length > 0) return entries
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

  return async function handleSkills(req, res) {
    try {
      fence(req, trusted, { allowedMethods: ['GET'] })
      let url
      try {
        url = new URL(req.url ?? '', 'http://localhost')
      } catch {
        fail(400, 'invalid request URL')
      }
      for (const key of url.searchParams.keys()) {
        if (!ALLOWED_QUERY_KEYS.has(key)) {
          fail(400, 'unknown query parameter')
        }
      }
      if (url.searchParams.getAll('workspaceId').length > 1 || url.searchParams.getAll('sessionId').length > 1) {
        fail(400, 'duplicate query parameter')
      }

      const workspaceId = validateOptionalId(url.searchParams.get('workspaceId'), 'workspaceId')
      const sessionId = validateOptionalId(url.searchParams.get('sessionId'), 'sessionId')
      const cwd = resolveCwd(ctx, config, { sessionId, workspaceId })

      const entries = await listSkillsForContext(ctx, config, { cwd, sessionId })
      const skills = []
      for (const skill of entries) {
        if (!skill || typeof skill.name !== 'string' || !skill.name.trim()) continue
        if (skill.invocation?.userInvocable === false || skill.userInvocable === false) continue
        const path = typeof skill.path === 'string' && skill.path
          ? skill.path
          : (skill.resourceBase?.kind === 'directory' && typeof skill.resourceBase.path === 'string'
            ? skill.resourceBase.path
            : undefined)
        const source = typeof skill.source === 'string' && skill.source
          ? skill.source
          : inferSkillSource(path)
        const modelInvocable = typeof skill.invocation?.modelInvocable === 'boolean'
          ? skill.invocation.modelInvocable
          : typeof skill.modelInvocable === 'boolean'
            ? skill.modelInvocable
            : true
        skills.push({
          name: skill.name,
          description: typeof skill.description === 'string' ? skill.description : '',
          source,
          ...(path !== undefined ? { path } : {}),
          modelInvocable,
        })
      }

      return send(res, 200, { skills })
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
  if (typeof ctx?.effect === 'function') {
    return ctx.effect(() => webServer.register({ kind: 'exact', path, handler }), 'workbench skills discovery')
  }
  return webServer.register({ kind: 'exact', path, handler })
}
