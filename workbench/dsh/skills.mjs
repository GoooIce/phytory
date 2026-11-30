/**
 * Host-side metadata-driven skills discovery & `user-only` invocation guard (Spec #33, Ticket #37).
 *
 * Serves:
 *   - `GET  /thoughtdag/api/skills?workspaceId=<id>&sessionId=<id>`
 *       Returns metadata-enriched discovered skills, the visible full Phytory Skills catalog
 *       (34 methodology + 5 research-action + domain extensions), and detected workspace signals.
 *   - `POST /thoughtdag/api/skills/check-invocation`
 *       Enforces the `user-only` redline so other skills or subagents cannot silently invoke
 *       user-only skills.
 */
import { existsSync, readFileSync } from 'node:fs'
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
  safeService,
  sendJson as send,
} from './host-utils.mjs'

const ALLOWED_QUERY_KEYS = new Set(['workspaceId', 'sessionId'])
const MAX_JSON_BODY = 64 * 1024

/**
 * Detect lightweight workspace capability signals (e.g. `typescript`, `git`) used
 * to gate conditional skills such as `setup-ts-deep-modules`.
 */
export function detectWorkspaceSignals(cwd) {
  if (typeof cwd !== 'string' || !cwd.trim()) return []
  const signals = []
  try {
    if (existsSync(join(cwd, '.git'))) {
      signals.push('git')
    }
    let hasTs = existsSync(join(cwd, 'tsconfig.json'))
      || existsSync(join(cwd, 'tsconfig.base.json'))
      || existsSync(join(cwd, 'workbench', 'tsconfig.json'))
    if (!hasTs) {
      const pkgPath = join(cwd, 'package.json')
      if (existsSync(pkgPath)) {
        try {
          const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
          const deps = { ...(pkg?.dependencies ?? {}), ...(pkg?.devDependencies ?? {}) }
          if (typeof deps.typescript === 'string' || typeof deps['@types/node'] === 'string') {
            hasTs = true
          }
        } catch { /* ignore unreadable package.json */ }
      }
    }
    if (hasTs) {
      signals.push('typescript')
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

async function readJsonBody(req) {
  let size = 0
  const chunks = []
  for await (const chunk of req) {
    const buf = Buffer.from(chunk)
    size += buf.length
    if (size > MAX_JSON_BODY) fail(413, 'request body too large')
    chunks.push(buf)
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim()
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      fail(400, 'request body must be a JSON object')
    }
    return parsed
  } catch (err) {
    if (err instanceof HostRouteError) throw err
    fail(400, 'invalid JSON body')
  }
}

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
  const getDomainSkills = typeof config.getDomainSkills === 'function'
    ? config.getDomainSkills
    : () => (Array.isArray(config.domainSkills) ? config.domainSkills : [])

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
          domainSkills: getDomainSkills(),
        })
        return send(res, result.allowed ? 200 : 403, result)
      }

      fence(req, trusted, { allowedMethods: ['GET'] })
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
      const workspaceSignals = signalDetector(cwd)
      const domainSkills = getDomainSkills()
      const catalog = buildEffectiveSkillsCatalog({ workspaceSignals, domainSkills })
      const catalogByName = new Map(catalog.map(item => [item.name, item]))

      const entries = await listSkillsForContext(ctx, config, { cwd, sessionId })
      const discovered = []
      for (const skill of entries) {
        if (!skill || typeof skill.name !== 'string' || !skill.name.trim()) continue
        if (skill.invocation?.userInvocable === false || skill.userInvocable === false) continue
        const name = skill.name.trim()
        const baseMeta = getPhytorySkillMetadata(name)
        const visibleMeta = catalogByName.get(name)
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
        const modelInvocable = visibleMeta
          ? visibleMeta.invocationPolicy === 'composable'
          : typeof skill.invocation?.modelInvocable === 'boolean'
            ? skill.invocation.modelInvocable
            : typeof skill.modelInvocable === 'boolean'
              ? skill.modelInvocable
              : true
        const invocationPolicy = visibleMeta?.invocationPolicy
          ?? (modelInvocable ? 'composable' : 'user-only')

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
