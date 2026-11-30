/** Read-only domain pack metadata and extension bundle host routes (ADR 0041). */
import { lstat, readFile, stat } from 'node:fs/promises'
import { validateWorkflowHooks } from '../../packages/workbench-protocols/src/workflow-hooks-contract.mjs'
import {
  HostRouteError,
  failHostRoute as fail,
  fence,
  normalizeMountPrefix,
  safeService,
  sendJson as send,
  trustedHostSet,
} from './host-utils.mjs'
import { registerDomainPackWorkflowHooks } from './workflow-hooks.mjs'

const PACK_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/
const SAFE_RELATIVE_URL_RE = /^\/(?!\/)/

function normalizeExtensions(rawList, prefix) {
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
