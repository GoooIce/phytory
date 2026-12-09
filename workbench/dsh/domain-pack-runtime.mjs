/**
 * Unified Host Domain Pack Runtime Facade (ADR-0008 / ADR-0016 / ADR-0017 / ADR-0018 / ADR-0019 / ADR-0022).
 *
 * Single deep module instantiated once per host via `createDomainPackHostRuntime(config)`
 * and composed internally from four cohesive sub-modules under `./domain-pack-runtime/`:
 *   1. `catalog.mjs`           — Catalog ingestion, projection & ADR-0018 lazy disk index loader
 *   2. `sidecars-store.mjs`    — ADR-0017 5-state sidecar endpoint/bindings store & `phytorySidecars` service
 *   3. `presets-and-skills.mjs`— Cordis domain-mode presets & zero-copy global skill provider registration
 *   4. `routes.mjs`            — HTTP `/thoughtdag/api/workbench/extensions` & confined-asset route handlers
 */
import { randomUUID } from 'node:crypto'
import { createWorkflowHooksRegistry } from './workflow-hooks.mjs'
import {
  collectInlineDomainReportPresets,
  collectInlineDomainStageActions,
  collectInlineDomainStageViews,
  createDomainPackCatalog,
} from './domain-pack-runtime/catalog.mjs'
import {
  DOMAIN_PACK_SKILL_PROVIDER_NAME,
  DOMAIN_PACK_SKILL_RANK,
  createDomainModePresetsAndSkillsRegistrar,
  createDomainPacksSkillProvider,
  readZeroCopyDomainSkill,
} from './domain-pack-runtime/presets-and-skills.mjs'
import {
  CONFINED_ASSET_ROUTE_CONTRACT_VERSION,
  createDomainPackRoutes,
} from './domain-pack-runtime/routes.mjs'
import {
  DESKTOP_SIDECAR_STATUSES,
  createSidecarsAndBindingsStore,
  detectGitWorkspaceSignals,
  publishHostSidecarEndpointUpdate,
  resetHostSidecarBridgeForTest,
  resolvePackBindingsGetter,
  resolveWorkspaceCwd,
} from './domain-pack-runtime/sidecars-store.mjs'

export {
  CONFINED_ASSET_ROUTE_CONTRACT_VERSION,
  DESKTOP_SIDECAR_STATUSES,
  DOMAIN_PACK_SKILL_PROVIDER_NAME,
  DOMAIN_PACK_SKILL_RANK,
  collectInlineDomainReportPresets,
  collectInlineDomainStageActions,
  collectInlineDomainStageViews,
  createDomainPacksSkillProvider,
  detectGitWorkspaceSignals,
  publishHostSidecarEndpointUpdate,
  readZeroCopyDomainSkill,
  resetHostSidecarBridgeForTest,
  resolvePackBindingsGetter,
  resolveWorkspaceCwd,
}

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

/**
 * Create an isolated, self-contained Host Domain Pack Runtime instance owning:
 *   - Single-pass catalog validation & storage (skills, quickTasks, mcpServers,
 *     domainMode, reportPresets, stageActions, stageViews, workflowHooks)
 *   - 5-state sidecar endpoint tracking & Dataset Binding tracking
 *   - `phytorySidecars` Cordis service provider
 *   - Domain Mode `agentPreset` & zero-copy `SkillProvider` registration
 *   - Single canonical `GET /thoughtdag/api/workbench/extensions`, bundle, & confined-asset routes
 */
export function createDomainPackHostRuntime(config = {}) {
  const runtimeId = randomUUID()
  let dynamicSkillMountingService = null
  let boundRootCtx = null

  const sidecarsStore = createSidecarsAndBindingsStore({
    domainPackBindings: config.domainPackBindings,
    sidecarEndpoints: config.sidecarEndpoints,
  })

  const workflowHooks = createWorkflowHooksRegistry([], {
    getSidecarEndpoint: sidecarsStore.getSidecarEndpoint,
    fetchFn: config.fetchFn,
    execFileFn: config.execFileFn,
  })

  const catalog = createDomainPackCatalog({
    config,
    workflowHooks,
    getBindingsForPack: sidecarsStore.getBindingsForPack,
  })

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

  const presetsAndSkills = createDomainModePresetsAndSkillsRegistrar({
    runtimeId,
    config,
    catalog,
    bindContext,
    getRuntime: () => runtime,
  })

  const routes = createDomainPackRoutes({
    config,
    catalog,
    getRuntime: () => runtime,
    getBoundRootCtx: () => boundRootCtx,
  })

  function dispose() {
    activeRuntimesById.delete(runtimeId)
    if (boundRootCtx && activeRuntimesByRootCtx.get(boundRootCtx) === runtime) {
      activeRuntimesByRootCtx.delete(boundRootCtx)
    }
    boundRootCtx = null
    dynamicSkillMountingService = null
    sidecarsStore.dispose()
    catalog.dispose()
  }

  const runtime = {
    runtimeId,
    workflowHooks,
    loadCatalog: catalog.loadCatalog,
    loadCatalogSync: catalog.loadCatalogSync,
    getPackEntry: catalog.getPackEntry,
    getDomainModeEntryByPresetId: catalog.getDomainModeEntryByPresetId,
    getDomainModes: catalog.getDomainModes,
    getQuickTasksForPreset: catalog.getQuickTasksForPreset,
    getQuickTasksByPreset: catalog.getQuickTasksByPreset,
    getMcpServersForPreset: catalog.getMcpServersForPreset,
    getAllMcpServers: catalog.getAllMcpServers,
    getDomainSkillIndexForPreset: catalog.getDomainSkillIndexForPreset,
    getGlobalNonDomainModeSkills: catalog.getGlobalNonDomainModeSkills,
    getRawGlobalNonDomainModeSkillEntries: catalog.getRawGlobalNonDomainModeSkillEntries,
    getAllRegisteredDomainSkills: catalog.getAllRegisteredDomainSkills,
    getReportPresets: catalog.getReportPresets,
    getStageActions: catalog.getStageActions,
    getStageViews: catalog.getStageViews,
    getPublicExtensions: catalog.getPublicExtensions,
    getSidecarEndpoint: sidecarsStore.getSidecarEndpoint,
    getSidecarEndpointsView: sidecarsStore.getSidecarEndpointsView,
    updateSidecarEndpoint: sidecarsStore.updateSidecarEndpoint,
    subscribeSidecarEndpoint: sidecarsStore.subscribeSidecarEndpoint,
    setPackBindings: sidecarsStore.setPackBindings,
    getBindingsForPack: sidecarsStore.getBindingsForPack,
    createPhytorySidecarsService: sidecarsStore.createPhytorySidecarsService,
    registerPhytorySidecars: sidecarsStore.registerPhytorySidecars,
    attachHostSidecarBridge: () => sidecarsStore.attachHostSidecarBridge(runtime),
    bindContext,
    setDynamicSkillMountingService: (service) => {
      dynamicSkillMountingService = service ?? null
    },
    getDynamicSkillMountingService: () => dynamicSkillMountingService,
    registerDomainModePresets: presetsAndSkills.registerDomainModePresets,
    registerGlobalDomainPackSkillProvider: presetsAndSkills.registerGlobalDomainPackSkillProvider,
    createExtensionsHandlers: routes.createExtensionsHandlers,
    registerExtensionsRoutes: routes.registerExtensionsRoutes,
    dispose,
  }

  activeRuntimesById.set(runtimeId, runtime)
  return runtime
}
