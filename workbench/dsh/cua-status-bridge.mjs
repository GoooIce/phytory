/**
 * Controlled Computer Use (CUA) Host Status & Revocation Bridge (ADR-0040 §4 / #311).
 *
 * Subscribes to native `dsh-cua` host events (`cua/operation-submit`, `session/event`,
 * `agent/disposed`) and optionally binds `ctx.cuaAccess` when `ui-cua` is enabled.
 * Exposes read-only status, single/bulk application grant revocation, and OS permission
 * guidance over dual-transport host routes while permanently hard-locking
 * `blockSystemInput: true` and `systemInputWritable: false` (never exposing any unlock path).
 */
import { DESKTOP_CUA_BLOCK_SYSTEM_INPUT } from '../../packages/workbench-protocols/src/desktop-ipc-contract.mjs'
import {
  failHostRoute,
  mountDualTransportRoutes,
  safeService,
} from './host-utils.mjs'

const CUA_ACTIVE_WINDOW_MS = 60_000
const ALLOWED_CUA_PERMISSIONS = new Set(['accessibility', 'screenRecording'])
const EMPTY_APPLICATIONS = Object.freeze({
  allowedApps: Object.freeze([]),
  blockedApps: Object.freeze([]),
  persistentAvailable: false,
})

function normalizeLocale(raw) {
  return raw === 'en' ? 'en' : 'zh'
}

function normalizeGrant(raw) {
  if (!raw || typeof raw !== 'object') return null
  const id = typeof raw.id === 'string' ? raw.id.trim() : ''
  const name = typeof raw.name === 'string' ? raw.name.trim() : ''
  if (!id || !name) return null
  return {
    id,
    name,
    ...(typeof raw.executablePath === 'string' && raw.executablePath.trim()
      ? { executablePath: raw.executablePath.trim() }
      : {}),
    ...(typeof raw.iconPath === 'string' && raw.iconPath.trim()
      ? { iconPath: raw.iconPath.trim() }
      : {}),
  }
}

function normalizeApplicationsState(raw) {
  if (!raw || typeof raw !== 'object') {
    return {
      allowedApps: [],
      blockedApps: [],
      persistentAvailable: false,
    }
  }
  return {
    allowedApps: Array.isArray(raw.allowedApps) ? raw.allowedApps.map(normalizeGrant).filter(Boolean) : [],
    blockedApps: Array.isArray(raw.blockedApps) ? raw.blockedApps.map(normalizeGrant).filter(Boolean) : [],
    persistentAvailable: Boolean(raw.persistentAvailable),
  }
}

export function registerCuaStatusBridge(ctx, config = {}) {
  const safeMode = Boolean(config?.safeMode)
  const nowFn = typeof config?.now === 'function' ? config.now : () => Date.now()
  let injectedCuaAccess = null
  const disposers = []

  // Map<`${sessionId}:${appId}`, { sessionId, appId, appName, method, windowId, lastUsedAt, turnActive, revoked }>
  const trackedApps = new Map()

  const resolveCuaAccess = () => (
    injectedCuaAccess
    ?? safeService(ctx, 'cuaAccess')
    ?? safeService(safeService(ctx, 'root'), 'cuaAccess')
    ?? null
  )

  if (typeof ctx?.inject === 'function') {
    try {
      ctx.inject(['cuaAccess'], (cuaCtx) => {
        const svc = safeService(cuaCtx, 'cuaAccess') ?? null
        injectedCuaAccess = svc
        if (typeof cuaCtx?.effect === 'function') {
          cuaCtx.effect(() => () => {
            if (injectedCuaAccess === svc) injectedCuaAccess = null
          }, 'workbench cua-status-bridge: cuaAccess')
        }
      })
    } catch { /* optional when ui-cua is disabled */ }
  }

  const projectActiveApps = () => {
    const now = nowFn()
    const out = []
    for (const entry of trackedApps.values()) {
      let status = 'inactive'
      if (!entry.revoked) {
        if (entry.turnActive && now - entry.lastUsedAt < CUA_ACTIVE_WINDOW_MS) {
          status = 'running'
        } else {
          status = 'done'
        }
      }
      out.push({
        sessionId: entry.sessionId,
        appId: entry.appId,
        appName: entry.appName,
        method: entry.method,
        ...(entry.windowId ? { windowId: entry.windowId } : {}),
        lastUsedAt: entry.lastUsedAt,
        status,
      })
    }
    out.sort((a, b) => (b.lastUsedAt - a.lastUsedAt) || a.appName.localeCompare(b.appName))
    return out
  }

  if (typeof ctx?.on === 'function') {
    const offSubmit = ctx.on('cua/operation-submit', (payload) => {
      if (safeMode) return
      if (!payload || typeof payload !== 'object') return
      const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId.trim() : ''
      const method = typeof payload.method === 'string' ? payload.method.trim() : ''
      const target = payload.target
      if (!sessionId || !target || typeof target !== 'object') return
      if (target.windowId === undefined && method !== 'launchApp') return
      const appId = typeof target.appId === 'string' ? target.appId.trim() : ''
      const appName = typeof target.appName === 'string' ? target.appName.trim() : ''
      if (!appId || !appName) return

      const key = `${sessionId}:${appId}`
      trackedApps.set(key, {
        sessionId,
        appId,
        appName,
        method: method || 'cua',
        windowId: typeof target.windowId === 'string' ? target.windowId : undefined,
        lastUsedAt: nowFn(),
        turnActive: true,
        revoked: false,
      })
    })
    if (typeof offSubmit === 'function') disposers.push(offSubmit)

    const offSessionEvent = ctx.on('session/event', (session, event) => {
      const sid = typeof session?.id === 'string' ? session.id.trim() : ''
      if (!sid || !event || typeof event !== 'object') return
      if (event.type === 'turn/end' || event.type === 'turn/cancelled') {
        for (const entry of trackedApps.values()) {
          if (entry.sessionId === sid) {
            entry.turnActive = false
          }
        }
      }
    })
    if (typeof offSessionEvent === 'function') disposers.push(offSessionEvent)

    const offDisposed = ctx.on('agent/disposed', (payload) => {
      const sid = typeof payload?.agent?.id === 'string' ? payload.agent.id.trim() : ''
      if (!sid) return
      for (const [key, entry] of [...trackedApps.entries()]) {
        if (entry.sessionId === sid) {
          trackedApps.delete(key)
        }
      }
    })
    if (typeof offDisposed === 'function') disposers.push(offDisposed)
  }

  const readCuaStatus = async () => {
    if (safeMode) {
      return {
        safeMode: true,
        available: false,
        blockSystemInput: DESKTOP_CUA_BLOCK_SYSTEM_INPUT,
        systemInputWritable: false,
        applications: { ...EMPTY_APPLICATIONS, allowedApps: [], blockedApps: [] },
        systemStatus: null,
        activeApps: [],
      }
    }
    const cuaAccess = resolveCuaAccess()
    const available = cuaAccess !== null
    let applications = { ...EMPTY_APPLICATIONS, allowedApps: [], blockedApps: [] }
    let systemStatus = null

    if (cuaAccess) {
      const [appsRes, sysRes] = await Promise.allSettled([
        typeof cuaAccess.applications === 'function' ? cuaAccess.applications() : Promise.resolve(null),
        typeof cuaAccess.systemStatus === 'function' ? cuaAccess.systemStatus() : Promise.resolve(null),
      ])
      if (appsRes.status === 'fulfilled' && appsRes.value) {
        applications = normalizeApplicationsState(appsRes.value)
      }
      if (sysRes.status === 'fulfilled' && sysRes.value && typeof sysRes.value === 'object') {
        systemStatus = sysRes.value
      }
    }

    return {
      safeMode: false,
      available,
      // Permanently hard-locked read-only policy (ADR-0040 §1)
      blockSystemInput: DESKTOP_CUA_BLOCK_SYSTEM_INPUT,
      systemInputWritable: false,
      applications,
      systemStatus,
      activeApps: projectActiveApps(),
    }
  }

  const markAppsRevoked = (ids) => {
    const revokedSet = new Set(ids)
    for (const entry of trackedApps.values()) {
      if (revokedSet.has(entry.appId)) {
        entry.turnActive = false
        entry.revoked = true
      }
    }
  }

  const routes = [
    {
      path: '/status',
      methods: ['GET'],
      label: 'workbench cua status',
      handle: async () => readCuaStatus(),
    },
    {
      path: '/revoke',
      methods: ['POST'],
      label: 'workbench cua revoke',
      handle: async ({ readBody }) => {
        const body = await readBody({ allowedFields: ['appId', 'all'] })
        const cuaAccess = resolveCuaAccess()
        const targetIds = new Set()

        if (body.all === true) {
          if (cuaAccess && typeof cuaAccess.applications === 'function') {
            try {
              const state = normalizeApplicationsState(await cuaAccess.applications())
              for (const app of state.allowedApps) {
                targetIds.add(app.id)
              }
            } catch { /* continue revoking tracked active apps */ }
          }
          for (const entry of trackedApps.values()) {
            if (!entry.revoked) targetIds.add(entry.appId)
          }
        } else if (typeof body.appId === 'string' && body.appId.trim()) {
          targetIds.add(body.appId.trim())
        } else {
          failHostRoute(400, 'appId or all: true is required')
        }

        const revokedIds = []
        const failedIds = []
        for (const id of targetIds) {
          if (cuaAccess && typeof cuaAccess.revoke === 'function') {
            try {
              await cuaAccess.revoke(id)
              revokedIds.push(id)
            } catch {
              failedIds.push(id)
            }
          } else {
            revokedIds.push(id)
          }
        }
        markAppsRevoked(revokedIds)

        return {
          ok: failedIds.length === 0,
          revokedIds,
          failedIds,
          blockSystemInput: DESKTOP_CUA_BLOCK_SYSTEM_INPUT,
          systemInputWritable: false,
        }
      },
    },
    {
      path: '/open-settings',
      methods: ['POST'],
      label: 'workbench cua open settings',
      handle: async ({ readBody }) => {
        if (safeMode) {
          failHostRoute(403, 'Controlled Computer Use is disabled in Safe Mode')
        }
        const body = await readBody({ allowedFields: ['permission', 'locale'] })
        if (typeof body.permission !== 'string' || !ALLOWED_CUA_PERMISSIONS.has(body.permission)) {
          failHostRoute(400, 'invalid permission target')
        }
        const cuaAccess = resolveCuaAccess()
        if (!cuaAccess || typeof cuaAccess.openSettings !== 'function') {
          failHostRoute(503, 'CUA permission service unavailable')
        }
        await cuaAccess.openSettings(body.permission, normalizeLocale(body.locale))
        return { ok: true, permission: body.permission }
      },
    },
    {
      path: '/request-permission',
      methods: ['POST'],
      label: 'workbench cua request permission',
      handle: async ({ readBody }) => {
        if (safeMode) {
          failHostRoute(403, 'Controlled Computer Use is disabled in Safe Mode')
        }
        const body = await readBody({ allowedFields: ['permission', 'locale'] })
        if (typeof body.permission !== 'string' || !ALLOWED_CUA_PERMISSIONS.has(body.permission)) {
          failHostRoute(400, 'invalid permission target')
        }
        const cuaAccess = resolveCuaAccess()
        if (!cuaAccess || typeof cuaAccess.requestPermission !== 'function') {
          failHostRoute(503, 'CUA permission service unavailable')
        }
        const systemStatus = await cuaAccess.requestPermission(body.permission, normalizeLocale(body.locale))
        return {
          ok: true,
          permission: body.permission,
          systemStatus: systemStatus ?? null,
        }
      },
    },
  ]

  return mountDualTransportRoutes(ctx, {
    basePath: '/api/cua',
    webServerKind: 'prefix',
    webServerLabel: 'workbench cua status bridge',
    routes,
    mountPrefix: config?.mountPrefix,
    trustedHosts: config?.trustedHosts,
    extraDisposers: [
      ...disposers,
      () => {
        trackedApps.clear()
        injectedCuaAccess = null
      },
    ],
  })
}
