/**
 * Zero-copy Domain Pack SkillProvider, Cordis Domain Mode `agentPreset`
 * registration, and global non-domain-mode skill provider mounting.
 */
import { existsSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { evaluateSkillDatasetReadiness } from '../../../packages/workbench-protocols/src/domain-mode-contract.mjs'
import { parseMarkdownFrontmatter } from '../../../packages/workbench-protocols/src/frontmatter.mjs'
import {
  SYMLINK_POLICIES,
  readConfinedFile,
  resolveConfinedPath,
} from '../../../packages/workbench-protocols/src/hardened-local-fs.mjs'
import { safeService } from '../host-utils.mjs'
import { detectGitWorkspaceSignals, resolvePackBindingsGetter } from './sidecars-store.mjs'

export const DOMAIN_PACK_SKILL_PROVIDER_NAME = 'domain-packs'
/** Matches `@deepseek-ai/dsh-skill` BUNDLED_SKILL_RANK so workspace `.dsh/skills/` (rank 100) overrides pack skills. */
export const DOMAIN_PACK_SKILL_RANK = 600

const __dirname = dirname(fileURLToPath(import.meta.url))
const SCOPE_PLUGIN_URL = pathToFileURL(join(__dirname, '..', 'domain-mode-scope-plugin.mjs')).href

const BASE_PRESET_WAIT_TIMEOUT_MS = 500
const BASE_PRESET_POLL_INTERVAL_MS = 10

function matchesWorkspaceSignals(entry, signalSet) {
  const reqs = Array.isArray(entry.requiresWorkspaceSignals) ? entry.requiresWorkspaceSignals : []
  for (const req of reqs) {
    if (!signalSet.has(String(req).trim().toLowerCase())) return false
  }
  return true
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

/**
 * Fallback composition mirroring `@deepseek-ai/dsh-web-app/presets/{standard,ptc}.patch.yml`
 * when `agentPresets.definitions` is unavailable (e.g. mocked unit tests).
 */
function buildFallbackBasePresetPlugins(basePreset = 'standard') {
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
 * Build Cordis Domain Mode `agentPreset` & global domain-pack skill provider registrars.
 */
export function createDomainModePresetsAndSkillsRegistrar({
  runtimeId,
  config = {},
  catalog,
  bindContext,
  getRuntime,
}) {
  function registerDomainModePresets(ctx, overrideConfig = {}) {
    const effectiveConfig = { ...config, ...overrideConfig }
    const modes = catalog.getDomainModes()
    if (modes.length === 0) return Promise.resolve(() => {})
    bindContext(ctx)

    const tasks = []
    const disposers = []

    const mountWithPresets = async (pCtx) => {
      const agentPresets = safeService(pCtx, 'agentPresets')
      if (!agentPresets || typeof agentPresets.register !== 'function') return

      for (const modeSummary of modes) {
        const entry = catalog.getDomainModeEntryByPresetId(modeSummary.presetId)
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

  function registerGlobalDomainPackSkillProvider(ctx, overrideConfig = {}) {
    const effectiveConfig = { ...config, ...overrideConfig }
    const entries = catalog.getRawGlobalNonDomainModeSkillEntries()
    if (entries.length === 0) return () => {}

    const mountProvider = (sCtx) => {
      const skills = safeService(sCtx, 'skills')
      if (!skills || typeof skills.registerProvider !== 'function') return () => {}
      const bindingsGetter = resolvePackBindingsGetter({
        domainRuntime: getRuntime(),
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

  return {
    registerDomainModePresets,
    registerGlobalDomainPackSkillProvider,
  }
}
