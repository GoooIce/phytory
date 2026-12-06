/** Read-only domain pack metadata and extension bundle host routes (ADR 0041). */
import { lstat, readFile, stat } from 'node:fs/promises'
import { validateWorkflowHooks } from '../../packages/workbench-protocols/src/workflow-hooks-contract.mjs'
import {
  validateDomainReportPreset,
  validateDomainStageActionDef,
  validateStageViewDef,
} from '../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs'
import {
  HostRouteError,
  failHostRoute as fail,
  fence,
  normalizeMountPrefix,
  safeService,
  sendJson as send,
  trustedHostSet,
} from './host-utils.mjs'
import { getRegisteredDomainPackEntry } from './domain-skill-registry.mjs'
import { registerDomainPackWorkflowHooks } from './workflow-hooks.mjs'

const PACK_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/
const SAFE_RELATIVE_URL_RE = /^\/(?!\/)/
const SHARED_REPORT_EXTENSIONS_SYMBOL = Symbol.for('phytory.domainReportExtensions')

function getSharedReportExtensionsMap() {
  if (!globalThis[SHARED_REPORT_EXTENSIONS_SYMBOL]) {
    globalThis[SHARED_REPORT_EXTENSIONS_SYMBOL] = new Map()
  }
  return globalThis[SHARED_REPORT_EXTENSIONS_SYMBOL]
}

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

export function registerDomainPackReportExtensions(domainExtensions = []) {
  const map = getSharedReportExtensionsMap()
  if (!Array.isArray(domainExtensions)) return map
  for (const item of domainExtensions) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    if (typeof item.id !== 'string' || !PACK_ID_RE.test(item.id)) continue
    const descriptor = item.descriptor && typeof item.descriptor === 'object' && !Array.isArray(item.descriptor)
      ? item.descriptor
      : null
    const reportPresets = extractValidatedReportPresets(
      item.reportPresets ?? descriptor?.reportPresets,
      item.id,
    )
    const stageActions = extractValidatedStageActions(
      item.stageActions ?? descriptor?.stageActions,
      item.id,
    )
    const stageViews = extractValidatedStageViews(
      item.stageViews ?? descriptor?.stageViews,
    )
    if (reportPresets.length === 0 && stageActions.length === 0 && stageViews.length === 0) continue
    map.set(item.id, {
      packId: item.id,
      packName: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : item.id,
      reportPresets,
      stageActions,
      stageViews,
    })
  }
  return map
}

export function clearRegisteredDomainReportExtensions() {
  getSharedReportExtensionsMap().clear()
}

export function getRegisteredDomainReportPresets(extraDomainExtensions = []) {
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
  if (Array.isArray(extraDomainExtensions)) {
    for (const item of extraDomainExtensions) {
      if (!item || typeof item !== 'object' || typeof item.id !== 'string' || !PACK_ID_RE.test(item.id)) continue
      const descriptor = item.descriptor && typeof item.descriptor === 'object' ? item.descriptor : null
      const presets = extractValidatedReportPresets(item.reportPresets ?? descriptor?.reportPresets, item.id)
      const packName = typeof item.name === 'string' && item.name.trim() ? item.name.trim() : item.id
      pushFrom(item.id, packName, presets)
    }
  }
  for (const entry of getSharedReportExtensionsMap().values()) {
    pushFrom(entry.packId, entry.packName, entry.reportPresets)
  }
  return out
}

export function getRegisteredDomainStageActions(extraDomainExtensions = []) {
  const seen = new Set()
  const out = []
  const pushFrom = (actions) => {
    for (const actionDef of actions) {
      if (seen.has(actionDef.name)) continue
      seen.add(actionDef.name)
      out.push(actionDef)
    }
  }
  if (Array.isArray(extraDomainExtensions)) {
    for (const item of extraDomainExtensions) {
      if (!item || typeof item !== 'object' || typeof item.id !== 'string' || !PACK_ID_RE.test(item.id)) continue
      const descriptor = item.descriptor && typeof item.descriptor === 'object' ? item.descriptor : null
      const actions = extractValidatedStageActions(item.stageActions ?? descriptor?.stageActions, item.id)
      pushFrom(actions)
    }
  }
  for (const entry of getSharedReportExtensionsMap().values()) {
    pushFrom(entry.stageActions)
  }
  return out
}

export function getRegisteredDomainStageViews(extraDomainExtensions = []) {
  const seen = new Set()
  const out = []
  const pushFrom = (packId, packName, views) => {
    for (const view of views) {
      if (seen.has(view.id)) continue
      seen.add(view.id)
      out.push({
        ...view,
        packId,
        ...(packName ? { packName } : {}),
      })
    }
  }
  if (Array.isArray(extraDomainExtensions)) {
    for (const item of extraDomainExtensions) {
      if (!item || typeof item !== 'object' || typeof item.id !== 'string' || !PACK_ID_RE.test(item.id)) continue
      const descriptor = item.descriptor && typeof item.descriptor === 'object' ? item.descriptor : null
      const views = extractValidatedStageViews(item.stageViews ?? descriptor?.stageViews)
      const packName = typeof item.name === 'string' && item.name.trim() ? item.name.trim() : item.id
      pushFrom(item.id, packName, views)
    }
  }
  for (const entry of getSharedReportExtensionsMap().values()) {
    pushFrom(entry.packId, entry.packName, entry.stageViews ?? [])
  }
  return out
}

function normalizeExtensions(rawList, _prefix) {
  const publicList = []
  const byId = new Map()
  if (!Array.isArray(rawList)) return { publicList, byId }

  for (const item of rawList) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    if (typeof item.id !== 'string' || !PACK_ID_RE.test(item.id)) continue
    if (byId.has(item.id)) continue

    const descriptor = item.descriptor && typeof item.descriptor === 'object' && !Array.isArray(item.descriptor)
      ? { id: item.id, ...item.descriptor }
      : null
    const retiredFields = ['loopTemplates', 'factoryTemplates'].filter(key =>
      Object.hasOwn(item, key) || (descriptor && Object.hasOwn(descriptor, key)),
    )
    if (retiredFields.length > 0) {
      console.warn(`Domain extension "${item.id}": ignored retired template fields: ${retiredFields.join(', ')}`)
      for (const key of retiredFields) if (descriptor) delete descriptor[key]
    }

    const rawHooks = item.workflowHooks ?? descriptor?.workflowHooks
    const validatedHooks = rawHooks
      ? validateWorkflowHooks(rawHooks, { packId: item.id, hasSidecar: true, requireDeclaredSidecar: false })
      : null

    const reportPresets = extractValidatedReportPresets(
      item.reportPresets ?? descriptor?.reportPresets,
      item.id,
    )
    const stageActions = extractValidatedStageActions(
      item.stageActions ?? descriptor?.stageActions,
      item.id,
    )
    const stageViews = extractValidatedStageViews(
      item.stageViews ?? descriptor?.stageViews,
    )

    if (descriptor) {
      if (reportPresets.length > 0) descriptor.reportPresets = reportPresets
      else delete descriptor.reportPresets
      if (stageActions.length > 0) descriptor.stageActions = stageActions
      else delete descriptor.stageActions
      if (stageViews.length > 0) descriptor.stageViews = stageViews
      else delete descriptor.stageViews
    }

    const runtimePack = getRegisteredDomainPackEntry(item.id)
    const rawDomainMode = item.domainMode && typeof item.domainMode === 'object' && !Array.isArray(item.domainMode)
      ? item.domainMode
      : null
    const publicDomainMode = rawDomainMode
      ? {
          presetId: rawDomainMode.presetId,
          name: rawDomainMode.name,
          description: rawDomainMode.description,
          ...(typeof rawDomainMode.order === 'number' ? { order: rawDomainMode.order } : {}),
          basePreset: rawDomainMode.basePreset || 'standard',
          skillMounting: rawDomainMode.skillMounting || 'dynamic',
        }
      : null
    const capabilities = runtimePack?.capabilities
      ?? (item.capabilities && typeof item.capabilities === 'object' && !Array.isArray(item.capabilities)
        ? item.capabilities
        : null)
    const quickTasks = runtimePack?.quickTasks?.length
      ? runtimePack.quickTasks
      : Array.isArray(item.quickTasks)
        ? item.quickTasks
        : Array.isArray(item.inlineQuickTasks)
          ? item.inlineQuickTasks
          : Array.isArray(descriptor?.quickTasks)
            ? descriptor.quickTasks
            : null

    if (descriptor) {
      if (publicDomainMode) descriptor.domainMode = publicDomainMode
      if (capabilities) descriptor.capabilities = capabilities
      if (quickTasks && quickTasks.length > 0) descriptor.quickTasks = quickTasks
    }

    const publicMeta = {
      id: item.id,
      name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : item.id,
      extensionModuleUrl: typeof item.extensionModuleUrl === 'string' && SAFE_RELATIVE_URL_RE.test(item.extensionModuleUrl)
        ? item.extensionModuleUrl
        : undefined,
      ...(descriptor ? { descriptor } : {}),
      ledgerRoutes: Array.isArray(item.ledgerRoutes)
        ? item.ledgerRoutes.filter(
            route => (typeof route === 'string' && route.trim()) || (route && typeof route === 'object' && typeof route.id === 'string'),
          )
        : [],
      presets: Array.isArray(item.presets)
        ? item.presets.filter(preset => typeof preset === 'string' && preset.trim())
        : [],
      ...(publicDomainMode ? { domainMode: publicDomainMode } : {}),
      ...(capabilities ? { capabilities } : {}),
      ...(quickTasks && quickTasks.length > 0 ? { quickTasks } : {}),
      ...(reportPresets.length > 0 ? { reportPresets } : {}),
      ...(stageActions.length > 0 ? { stageActions } : {}),
      ...(stageViews.length > 0 ? { stageViews } : {}),
      ...(validatedHooks?.ok ? { workflowHooks: validatedHooks.hooks } : {}),
      protocolPresets: item.protocolPresets && typeof item.protocolPresets === 'object' && !Array.isArray(item.protocolPresets)
        ? Object.fromEntries(
            Object.entries(item.protocolPresets).filter(
              ([key, val]) => typeof key === 'string' && key && typeof val === 'string' && val,
            ),
          )
        : {},
    }
    publicList.push(publicMeta)

    const bundlePath = typeof item.extensionBundlePath === 'string' && !item.extensionBundlePath.includes('\0')
      ? item.extensionBundlePath
      : null
    byId.set(item.id, { publicMeta, bundlePath })
  }

  return { publicList, byId }
}

export function createDomainExtensionsHandlers(config = {}) {
  const prefix = normalizeMountPrefix(config.mountPrefix)
  const trusted = trustedHostSet(config.trustedHosts)
  const { publicList, byId } = normalizeExtensions(config.domainExtensions, prefix)
  const packPrefix = `${prefix}/domain-packs/`

  const metadataHandler = async (req, res) => {
    try {
      fence(req, trusted, { allowedMethods: ['GET'] })
      return send(res, 200, { extensions: publicList })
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

      const entry = byId.get(packId)
      if (!entry || !entry.bundlePath) fail(404, 'domain extension not found')

      let lst
      try {
        lst = await lstat(entry.bundlePath)
      } catch (error) {
        if (error?.code === 'ENOENT') fail(404, 'domain extension bundle not built')
        throw error
      }
      if (lst.isSymbolicLink() || !lst.isFile()) {
        fail(403, 'domain extension bundle must be a regular file')
      }
      const st = await stat(entry.bundlePath)
      if (!st.isFile()) fail(403, 'domain extension bundle must be a regular file')
      const body = await readFile(entry.bundlePath)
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

  return { metadataHandler, bundleHandler }
}

export function registerDomainExtensions(ctx, config = {}) {
  if (Array.isArray(config.domainExtensions) && config.domainExtensions.length > 0) {
    registerDomainPackWorkflowHooks(config.domainExtensions)
    registerDomainPackReportExtensions(config.domainExtensions)
  }
  const webServer = safeService(ctx, 'webServer')
  if (!webServer || typeof webServer.register !== 'function') {
    return () => {}
  }
  const prefix = normalizeMountPrefix(config.mountPrefix)
  const { metadataHandler, bundleHandler } = createDomainExtensionsHandlers(config)
  const register = () => {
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
    return () => {
      offBundle?.()
      offMeta?.()
    }
  }
  if (typeof ctx?.effect === 'function') {
    return ctx.effect(register, 'workbench domain extensions')
  }
  return register()
}
