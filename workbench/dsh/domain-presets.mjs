/**
 * Declarative `manifest.domainMode` -> `dsh` `agentPreset` registration,
 * global non-domainMode `domain-packs` SkillProvider wiring, and read-only
 * `GET /thoughtdag/api/domain-extensions` static capabilities & quickTasks API
 * (ADR-0017 / ADR-0018 / ADR-0019).
 */
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  DOMAIN_PACK_SKILL_PROVIDER_NAME,
  DOMAIN_PACK_SKILL_RANK,
  createDomainPacksSkillProvider,
  getDomainModeEntryByPresetId,
  getRawGlobalNonDomainModeSkillEntries,
  getRegisteredDomainModes,
} from './domain-skill-registry.mjs'
import { getSharedPackBindingsForPack } from './active-tasks-registry.mjs'
import {
  HostRouteError,
  failHostRoute as fail,
  fence,
  normalizeMountPrefix,
  safeService,
  sendJson as send,
  trustedHostSet,
} from './host-utils.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const SCOPE_PLUGIN_URL = pathToFileURL(join(__dirname, 'domain-mode-scope-plugin.mjs')).href
const ALLOWED_QUERY_KEYS = new Set(['presetId'])
const BASE_PRESET_WAIT_TIMEOUT_MS = 500
const BASE_PRESET_POLL_INTERVAL_MS = 10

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

/**
 * Register every enabled domain pack's `manifest.domainMode` as a custom `dsh`
 * `agentPreset` inheriting `standard` or `ptc` in its own isolated scope.
 */
export function registerDomainModePresets(ctx, config = {}) {
  const modes = getRegisteredDomainModes()
  if (modes.length === 0) return Promise.resolve(() => {})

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
            packId: entry.packId,
            packName: entry.packName,
            presetId: dm.presetId,
            basePreset,
            skillMounting: dm.skillMounting,
            ...(dm.environmentNote ? { environmentNote: dm.environmentNote } : {}),
            ...(typeof config?.dshNodeModulesDir === 'string' && config.dshNodeModulesDir.trim()
              ? { dshNodeModulesDir: config.dshNodeModulesDir.trim() }
              : {}),
            ...(typeof config?.stateDir === 'string' && config.stateDir.trim()
              ? { stateDir: config.stateDir.trim() }
              : {}),
            ...(typeof (config?.pythonBin ?? config?.python) === 'string' && String(config?.pythonBin ?? config?.python).trim()
              ? { pythonBin: String(config?.pythonBin ?? config?.python).trim() }
              : {}),
            ...(typeof config?.nodeBin === 'string' && config.nodeBin.trim()
              ? { nodeBin: config.nodeBin.trim() }
              : {}),
          },
        },
      ]

      const resolvedBaseUrl = resolveDshAnchorBaseUrl(config, baseRecord)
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
export function registerGlobalDomainPackSkillProvider(ctx, config = {}) {
  const entries = getRawGlobalNonDomainModeSkillEntries()
  if (entries.length === 0) return () => {}

  const mountProvider = (sCtx) => {
    const skills = safeService(sCtx, 'skills')
    if (!skills || typeof skills.registerProvider !== 'function') return () => {}
    const sidecarsSvc = safeService(sCtx, 'phytorySidecars')
    const getBindingsForPack = (packId) => {
      if (config?.domainPackBindings && typeof config.domainPackBindings === 'object' && Object.hasOwn(config.domainPackBindings, packId)) {
        return config.domainPackBindings[packId] || {}
      }
      if (sidecarsSvc && typeof sidecarsSvc.getBindings === 'function') {
        return sidecarsSvc.getBindings(packId)
      }
      return getSharedPackBindingsForPack(packId)
    }
    return skills.registerProvider(() =>
      createDomainPacksSkillProvider({
        entries,
        getBindingsForPack,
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
 * Create the host read-only handler for `GET /thoughtdag/api/domain-extensions`
 * returning zero-process statically aggregated capability summaries per domain
 * mode and pack-isolated `quickTasks`.
 */
export function createDomainModeCapabilitiesHandler(config = {}) {
  const trusted = trustedHostSet(config.trustedHosts)

  return async function handleDomainModeCapabilities(req, res) {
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
      if (url.searchParams.getAll('presetId').length > 1) {
        fail(400, 'duplicate query parameter')
      }

      const domainModes = getRegisteredDomainModes()
      const quickTasksByPreset = Object.fromEntries(
        domainModes.map((dm) => [dm.presetId, dm.quickTasks]),
      )

      const rawPresetId = url.searchParams.get('presetId')
      if (rawPresetId !== null && rawPresetId.trim() !== '') {
        const presetId = rawPresetId.trim()
        if (/[\0/\\]/.test(presetId)) {
          fail(400, 'invalid presetId')
        }
        const matched = domainModes.find((dm) => dm.presetId === presetId) ?? null
        return send(res, 200, {
          presetId,
          isDomainMode: matched !== null,
          domainMode: matched,
          capabilities: matched ? matched.capabilities : null,
          quickTasks: matched ? matched.quickTasks : [],
          domainModes,
        })
      }

      return send(res, 200, {
        domainModes,
        quickTasksByPreset,
      })
    } catch (error) {
      if (error instanceof HostRouteError) {
        return send(res, error.status, { error: error.message }, error.headers)
      }
      return send(res, 500, { error: 'domain extensions capabilities unavailable' })
    }
  }
}

export function registerDomainModeRoutes(ctx, config = {}) {
  const webServer = safeService(ctx, 'webServer')
  if (!webServer || typeof webServer.register !== 'function') {
    return () => {}
  }
  const prefix = normalizeMountPrefix(config.mountPrefix)
  const handler = createDomainModeCapabilitiesHandler(config)
  const mount = () =>
    webServer.register({
      kind: 'exact',
      path: `${prefix}/api/domain-extensions`,
      handler,
    })
  if (typeof ctx?.effect === 'function') {
    return ctx.effect(mount, 'workbench domain mode capabilities')
  }
  return mount()
}
