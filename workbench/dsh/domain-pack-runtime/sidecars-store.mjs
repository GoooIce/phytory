/**
 * Sidecar Endpoint Store (ADR-0017 5-state retention), Dataset Bindings Store,
 * narrow `host-entry.mjs` sidecar IPC bridge, official `phytorySidecars` Cordis
 * service, and canonical workspace/bindings helpers.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { DESKTOP_SIDECAR_STATUSES } from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs'
import { isPlainObject, safeService } from '../host-utils.mjs'

export { DESKTOP_SIDECAR_STATUSES }

const HOST_SIDECAR_BRIDGE_SYMBOL = Symbol.for('phytory.hostSidecarIpcBridge')

function getHostSidecarIpcBridge() {
  if (!globalThis[HOST_SIDECAR_BRIDGE_SYMBOL]) {
    globalThis[HOST_SIDECAR_BRIDGE_SYMBOL] = {
      latestByPack: new Map(),
      attachedRuntimes: new Set(),
    }
  }
  return globalThis[HOST_SIDECAR_BRIDGE_SYMBOL]
}

export function normalizeSidecarEndpointRecord({
  packId,
  baseUrl = null,
  status = undefined,
  updatedAt = new Date().toISOString(),
} = {}) {
  if (typeof packId !== 'string' || !packId.trim()) {
    throw new TypeError('packId must be a non-empty string')
  }
  const cleanId = packId.trim()
  const cleanUrl = typeof baseUrl === 'string' && baseUrl.trim() ? baseUrl.trim() : null
  const cleanStatus = typeof status === 'string' && status.trim()
    ? status.trim()
    : (cleanUrl ? 'ready' : 'stopped')
  return {
    packId: cleanId,
    baseUrl: cleanUrl,
    status: cleanStatus,
    updatedAt: typeof updatedAt === 'string' ? updatedAt : new Date().toISOString(),
  }
}

/**
 * Narrow process-level IPC entry strictly for `apps/desktop/src/host-entry.mjs`
 * (`sidecar-endpoint-update` -> active DomainPackHostRuntime). Always retains
 * `{ packId, baseUrl: null, status, updatedAt }` across all 5 sidecar states.
 */
export function publishHostSidecarEndpointUpdate({
  packId,
  baseUrl = null,
  status = undefined,
  updatedAt = new Date().toISOString(),
} = {}) {
  const record = normalizeSidecarEndpointRecord({ packId, baseUrl, status, updatedAt })
  const bridge = getHostSidecarIpcBridge()
  bridge.latestByPack.set(record.packId, record)
  for (const runtime of [...bridge.attachedRuntimes]) {
    try {
      runtime.updateSidecarEndpoint(record)
    } catch {
      /* isolate runtime listener errors */
    }
  }
  return { ...record }
}

/**
 * Reset the narrow host sidecar IPC bridge buffer (strictly for isolated IPC bridge tests).
 */
export function resetHostSidecarBridgeForTest() {
  const bridge = getHostSidecarIpcBridge()
  bridge.latestByPack.clear()
  bridge.attachedRuntimes.clear()
}

/**
 * Detect workspace signals (currently Git presence) for a given working directory.
 */
export function detectGitWorkspaceSignals(cwd) {
  if (typeof cwd !== 'string' || !cwd.trim()) return []
  const signals = []
  try {
    if (existsSync(join(cwd, '.git'))) {
      signals.push('git')
    }
  } catch { /* non-existent or unreadable cwd */ }
  return signals
}

/**
 * Resolve effective workspace CWD from `sessionId` -> `workspaceId` -> `workingDirectory` -> `defaultCwd`.
 */
export function resolveWorkspaceCwd(
  ctx,
  { sessionId = null, workspaceId = null, defaultCwd = null, fallbackToProcessCwd = false } = {},
) {
  if (sessionId) {
    const sessions = safeService(ctx, 'sessions')
    if (sessions) {
      const live = typeof sessions.get === 'function'
        ? sessions.get(sessionId)
        : (typeof sessions.sessionOf === 'function' ? sessions.sessionOf(sessionId) : undefined)
      const candidate = live?.cwd ?? live?.workingDirectory ?? live?.meta?.cwd
      if (typeof candidate === 'string' && candidate.trim()) {
        return candidate.trim()
      }
      if (typeof sessions.list === 'function') {
        const listed = sessions.list()
        if (Array.isArray(listed)) {
          const match = listed.find((item) => item && item.id === sessionId)
          const listCwd = match?.cwd ?? match?.workingDirectory ?? match?.meta?.cwd
          if (typeof listCwd === 'string' && listCwd.trim()) {
            return listCwd.trim()
          }
        }
      }
    }
  }
  if (workspaceId) {
    const registry = safeService(ctx, 'workspaceRegistry')
    if (registry && typeof registry.get === 'function') {
      const workspace = registry.get(workspaceId)
      if (typeof workspace?.path === 'string' && workspace.path.trim()) {
        return workspace.path.trim()
      }
    }
  }
  const workingDir = safeService(ctx, 'workingDirectory')
  if (typeof workingDir?.defaultDirectory === 'string' && workingDir.defaultDirectory.trim()) {
    return workingDir.defaultDirectory.trim()
  }
  if (typeof defaultCwd === 'string' && defaultCwd.trim()) {
    return defaultCwd.trim()
  }
  return fallbackToProcessCwd ? process.cwd() : null
}

export function cloneBindingsObject(rawBindings) {
  if (!isPlainObject(rawBindings)) return {}
  const copy = {}
  for (const [slotId, slot] of Object.entries(rawBindings)) {
    if (typeof slot === 'string' && slot.trim()) {
      copy[slotId] = {
        path: slot.trim(),
        schemaVersion: null,
        required: false,
      }
      continue
    }
    if (!isPlainObject(slot)) continue
    copy[slotId] = {
      path: typeof slot.path === 'string' ? slot.path : '',
      schemaVersion: typeof slot.schemaVersion === 'string' ? slot.schemaVersion : null,
      required: Boolean(slot.required),
    }
  }
  return copy
}

/**
 * Single canonical Dataset Binding resolver shared across all host modules.
 * Resolution priority: explicit `getBindingsForPack` -> explicit `domainPackBindings`
 * config override -> `domainRuntime.getBindingsForPack` -> `ctx.phytorySidecars.getBindings` -> `{}`.
 */
export function resolvePackBindingsGetter({
  domainRuntime = null,
  ctx = null,
  domainPackBindings = null,
  getBindingsForPack = null,
} = {}) {
  if (typeof getBindingsForPack === 'function') {
    return (packId) => {
      if (typeof packId !== 'string' || !packId.trim()) return {}
      return getBindingsForPack(packId.trim()) ?? {}
    }
  }
  return (packId) => {
    if (typeof packId !== 'string' || !packId.trim()) return {}
    const cleanId = packId.trim()
    if (isPlainObject(domainPackBindings) && Object.hasOwn(domainPackBindings, cleanId)) {
      return cloneBindingsObject(domainPackBindings[cleanId])
    }
    if (domainRuntime && typeof domainRuntime.getBindingsForPack === 'function') {
      return domainRuntime.getBindingsForPack(cleanId)
    }
    const sidecarsSvc = safeService(ctx, 'phytorySidecars')
    if (sidecarsSvc && typeof sidecarsSvc.getBindings === 'function') {
      return sidecarsSvc.getBindings(cleanId) ?? {}
    }
    return {}
  }
}

/**
 * Create a per-runtime sidecar endpoint & dataset binding store with ADR-0017
 * 5-state retention and official `phytorySidecars` Cordis service provider.
 */
export function createSidecarsAndBindingsStore({
  domainPackBindings = null,
  sidecarEndpoints: initialSidecarEndpoints = null,
} = {}) {
  const sidecarEndpoints = new Map()
  const sidecarListeners = new Map()
  const packBindings = new Map()
  let bridgeDetacher = null

  function getSidecarEndpoint(packId) {
    if (typeof packId !== 'string' || !packId.trim()) return null
    const raw = sidecarEndpoints.get(packId.trim())
    if (!raw) return null
    return { ...raw }
  }

  function updateSidecarEndpoint({
    packId,
    baseUrl = null,
    status = undefined,
    updatedAt = new Date().toISOString(),
  } = {}) {
    const record = normalizeSidecarEndpointRecord({ packId, baseUrl, status, updatedAt })
    sidecarEndpoints.set(record.packId, record)
    const direct = sidecarListeners.get(record.packId)
    if (direct) {
      for (const listener of [...direct]) {
        try {
          listener({ ...record })
        } catch {
          /* isolate subscriber failures */
        }
      }
    }
    return { ...record }
  }

  function subscribeSidecarEndpoint(packId, listener) {
    if (typeof packId !== 'string' || !packId.trim() || typeof listener !== 'function') {
      return () => {}
    }
    const cleanId = packId.trim()
    let bucket = sidecarListeners.get(cleanId)
    if (!bucket) {
      bucket = new Set()
      sidecarListeners.set(cleanId, bucket)
    }
    bucket.add(listener)
    let disposed = false
    return () => {
      if (disposed) return
      disposed = true
      bucket.delete(listener)
      if (bucket.size === 0) {
        sidecarListeners.delete(cleanId)
      }
    }
  }

  function setPackBindings(bindingsByPack) {
    packBindings.clear()
    if (!isPlainObject(bindingsByPack)) return packBindings
    for (const [packId, slots] of Object.entries(bindingsByPack)) {
      if (typeof packId !== 'string' || !packId.trim()) continue
      packBindings.set(packId.trim(), cloneBindingsObject(slots))
    }
    return packBindings
  }

  function getBindingsForPack(packId) {
    if (typeof packId !== 'string' || !packId.trim()) return {}
    return cloneBindingsObject(packBindings.get(packId.trim()))
  }

  if (isPlainObject(domainPackBindings)) {
    setPackBindings(domainPackBindings)
  }

  if (initialSidecarEndpoints instanceof Map) {
    for (const [packId, raw] of initialSidecarEndpoints.entries()) {
      if (typeof packId !== 'string' || !packId.trim()) continue
      if (typeof raw === 'string') {
        updateSidecarEndpoint({ packId, baseUrl: raw, status: 'ready' })
      } else if (isPlainObject(raw)) {
        updateSidecarEndpoint({
          packId,
          baseUrl: raw.baseUrl ?? null,
          status: raw.status,
          updatedAt: raw.updatedAt,
        })
      }
    }
  } else if (isPlainObject(initialSidecarEndpoints)) {
    for (const [packId, raw] of Object.entries(initialSidecarEndpoints)) {
      if (typeof raw === 'string') {
        updateSidecarEndpoint({ packId, baseUrl: raw, status: 'ready' })
      } else if (isPlainObject(raw)) {
        updateSidecarEndpoint({
          packId,
          baseUrl: raw.baseUrl ?? null,
          status: raw.status,
          updatedAt: raw.updatedAt,
        })
      }
    }
  }

  function createPhytorySidecarsService() {
    return Object.freeze({
      getEndpoint(packId) {
        return getSidecarEndpoint(packId)
      },
      getBindings(packId) {
        return getBindingsForPack(packId)
      },
      onChanged(packId, listener) {
        return subscribeSidecarEndpoint(packId, listener)
      },
    })
  }

  function registerPhytorySidecars(ctx) {
    const service = createPhytorySidecarsService()
    let dispose = () => {}
    if (typeof ctx?.provide === 'function') {
      dispose = ctx.provide('phytorySidecars', service)
    }
    return { service, dispose }
  }

  function attachHostSidecarBridge(receiver) {
    const bridge = getHostSidecarIpcBridge()
    for (const rec of bridge.latestByPack.values()) {
      updateSidecarEndpoint(rec)
    }
    const target = receiver ?? { updateSidecarEndpoint }
    bridge.attachedRuntimes.add(target)
    let detached = false
    const detach = () => {
      if (detached) return
      detached = true
      bridge.attachedRuntimes.delete(target)
      if (bridgeDetacher === detach) bridgeDetacher = null
    }
    bridgeDetacher = detach
    return detach
  }

  function dispose() {
    bridgeDetacher?.()
    bridgeDetacher = null
    sidecarListeners.clear()
    sidecarEndpoints.clear()
    packBindings.clear()
  }

  return {
    getSidecarEndpoint,
    getSidecarEndpointsView: () => ({
      get: (packId) => getSidecarEndpoint(packId),
    }),
    updateSidecarEndpoint,
    subscribeSidecarEndpoint,
    setPackBindings,
    getBindingsForPack,
    createPhytorySidecarsService,
    registerPhytorySidecars,
    attachHostSidecarBridge,
    dispose,
  }
}
