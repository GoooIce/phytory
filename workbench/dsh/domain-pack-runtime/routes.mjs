/**
 * HTTP route handlers for Domain Pack extensions metadata, extension bundles,
 * and ADR-0022 Confined Asset Routes (wrapping `createConfinedAssetResolver`).
 */
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import {
  CONFINED_ASSET_ROUTE_CONTRACT_VERSION,
  buildConfinedAssetErrorResponse,
  createConfinedAssetResolver,
} from '../../../packages/workbench-protocols/src/confined-asset-resolver.mjs'
import {
  SYMLINK_POLICIES,
  readConfinedFile,
} from '../../../packages/workbench-protocols/src/hardened-local-fs.mjs'
import {
  DOMAIN_PACK_ID_RE,
  computeDatasetSlotStatus,
  enrichPublicExtensionDatasetStatus,
} from '../../../packages/workbench-protocols/src/domain-pack-projection.mjs'
import {
  HostRouteError,
  assertTrustedRequestHost,
  failHostRoute as fail,
  fence,
  normalizeMountPrefix,
  safeService,
  sendJson as send,
  trustedHostSet,
} from '../host-utils.mjs'
import { resolvePackBindingsGetter } from './sidecars-store.mjs'

export { CONFINED_ASSET_ROUTE_CONTRACT_VERSION }

const ALLOWED_EXTENSIONS_QUERY_KEYS = new Set(['presetId'])

/**
 * Create the canonical read-only HTTP handlers & Cordis webServer route registrar for:
 *   - `GET /thoughtdag/api/workbench/extensions` (with optional `?presetId=...` query)
 *   - `GET/HEAD /thoughtdag/domain-packs/<packId>/extension.mjs`
 *   - `GET/HEAD /domain-packs/<packId>/*` (ADR-0022 confined assets)
 */
export function createDomainPackRoutes({
  config = {},
  catalog,
  getRuntime,
  getBoundRootCtx,
}) {
  function createExtensionsHandlers(overrideConfig = {}) {
    const effectiveConfig = { ...config, ...overrideConfig }
    const prefix = normalizeMountPrefix(effectiveConfig.mountPrefix)
    const trusted = trustedHostSet(effectiveConfig.trustedHosts)
    const packPrefix = `${prefix}/domain-packs/`

    const ensureCatalogReady = async () => {
      if (!catalog.isLoaded()) {
        await catalog.loadCatalog(effectiveConfig.domainExtensions)
      }
    }

    const resolveBindings = (packId) => {
      const getter = resolvePackBindingsGetter({
        domainRuntime: getRuntime(),
        ctx: effectiveConfig.ctx ?? getBoundRootCtx(),
        domainPackBindings: effectiveConfig.domainPackBindings,
        getBindingsForPack: effectiveConfig.getBindingsForPack,
      })
      return getter(packId)
    }

    const enrichPublicExtensionWithDatasetStatus = (ext) => {
      const record = catalog.getPackEntry(ext.id)
      if (!record) return ext
      const status = computeDatasetSlotStatus({
        requiredDatasetSlots: record.requiredDatasetSlots,
        reportPresets: record.reportPresets,
        bindings: resolveBindings(ext.id),
      })
      return enrichPublicExtensionDatasetStatus(ext, status)
    }

    const metadataHandler = async (req, res) => {
      try {
        fence(req, trusted, { allowedMethods: ['GET'] })
        let url
        try {
          url = new URL(req.url ?? '', 'http://localhost')
        } catch {
          fail(400, 'invalid request URL')
        }
        for (const key of url.searchParams.keys()) {
          if (!ALLOWED_EXTENSIONS_QUERY_KEYS.has(key)) {
            fail(400, 'unknown query parameter')
          }
        }
        if (url.searchParams.getAll('presetId').length > 1) {
          fail(400, 'duplicate query parameter')
        }

        await ensureCatalogReady()

        const domainModes = catalog.getDomainModes()
        const quickTasksByPreset = catalog.getQuickTasksByPreset()
        const enrichedExtensions = catalog
          .getPublicExtensions()
          .map(enrichPublicExtensionWithDatasetStatus)

        const rawPresetId = url.searchParams.get('presetId')
        if (rawPresetId !== null && rawPresetId.trim() !== '') {
          const presetId = rawPresetId.trim()
          if (/[\0/\\]/.test(presetId)) {
            fail(400, 'invalid presetId')
          }
          const matched = domainModes.find((dm) => dm.presetId === presetId) ?? null
          return send(res, 200, {
            extensions: matched ? enrichedExtensions.filter((e) => e.id === matched.packId) : [],
            presetId,
            isDomainMode: matched !== null,
            domainMode: matched,
            capabilities: matched ? matched.capabilities : null,
            quickTasks: matched ? matched.quickTasks : [],
            domainModes,
            quickTasksByPreset,
          })
        }

        return send(res, 200, {
          extensions: enrichedExtensions,
          domainModes,
          quickTasksByPreset,
        })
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
        if (!DOMAIN_PACK_ID_RE.test(packId)) fail(400, 'invalid domain pack id')

        await ensureCatalogReady()

        const bundlePath = catalog.getBundlePath(packId)
        if (!bundlePath) fail(404, 'domain extension not found')

        const packEntry = catalog.getPackEntry(packId)
        const resolvedBundle = resolve(bundlePath)
        let rootDir
        let relPath
        if (packEntry?.packVersionDir) {
          rootDir = resolve(packEntry.packVersionDir)
          const rawRel = relative(rootDir, resolvedBundle)
          if (!rawRel || rawRel === '.' || rawRel.startsWith('..') || isAbsolute(rawRel)) {
            fail(403, 'domain extension bundle escapes pack directory')
          }
          relPath = rawRel.split(sep).join('/')
        } else {
          rootDir = dirname(resolvedBundle)
          relPath = basename(resolvedBundle)
        }

        const confined = await readConfinedFile({
          rootDir,
          relativePath: relPath,
          symlinkPolicy: SYMLINK_POLICIES.REJECT_ALL,
          headOnly: req.method === 'HEAD',
        })
        if (!confined.ok) {
          if (confined.status === 404) fail(404, 'domain extension bundle not built')
          fail(confined.status || 403, 'domain extension bundle must be a regular file')
        }
        const byteLength = confined.byteLength ?? confined.body?.length ?? 0
        res.writeHead(200, {
          'content-type': 'text/javascript; charset=utf-8',
          'content-length': byteLength,
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
        })
        res.end(req.method === 'HEAD' ? undefined : confined.body)
      } catch (error) {
        if (error instanceof HostRouteError) {
          return send(res, error.status, { error: error.message }, error.headers)
        }
        return send(res, 500, { error: 'domain extension unavailable' })
      }
    }

    const disabledIdsFromConfig = new Set(
      Array.isArray(effectiveConfig.disabledDomainPackIds)
        ? effectiveConfig.disabledDomainPackIds
            .filter((id) => typeof id === 'string' && id.trim())
            .map((id) => id.trim())
        : [],
    )

    const confinedAssetResolver = createConfinedAssetResolver({
      isSafeMode: () => Boolean(effectiveConfig.safeMode),
      lookupPack: async (packId) => {
        await ensureCatalogReady()
        const disabledState = catalog.getDisabledPackState(packId)
        if (disabledState) {
          return {
            disabled: true,
            safeMode: Boolean(disabledState.safeMode),
            status: disabledState.status || 'disabled',
          }
        }
        if (disabledIdsFromConfig.has(packId)) {
          return { disabled: true, status: 'disabled' }
        }
        const pack = catalog.getPackEntry(packId)
        if (!pack) return null
        return {
          status: 'ready',
          versionDir: pack.packVersionDir || null,
          declaredDatasetSlots: pack.declaredDatasetSlots,
          lookupDatasetSlot: (slotId) => {
            const bindings = resolveBindings(packId)
            return bindings && Object.hasOwn(bindings, slotId) ? bindings[slotId] : null
          },
        }
      },
      lookupWorkspaceRoot: async (workspaceId) => {
        if (typeof effectiveConfig.resolveWorkspaceRootById === 'function') {
          const resolvedWs = await effectiveConfig.resolveWorkspaceRootById(workspaceId)
          return typeof resolvedWs === 'string' && resolvedWs.trim() ? resolvedWs.trim() : null
        }
        const registry = safeService(effectiveConfig.ctx ?? getBoundRootCtx(), 'workspaceRegistry')
        const ws = typeof registry?.get === 'function' ? registry.get(workspaceId) : null
        return typeof ws?.path === 'string' && ws.path.trim() ? ws.path.trim() : null
      },
    })

    const confinedAssetHandler = async (req, res) => {
      const headOnly = req.method === 'HEAD'
      let result
      try {
        const host = assertTrustedRequestHost(req, trusted)
        const protocol = req.socket?.encrypted ? 'https:' : 'http:'
        const expectedSameOrigin = `${protocol}//${host.host}`
        result = await confinedAssetResolver.resolve({
          method: req.method,
          rawUrl: req.url ?? '',
          origin: req.headers?.origin,
          referer: req.headers?.referer,
          expectedSameOrigin,
        })
      } catch (error) {
        if (error instanceof HostRouteError) {
          result = buildConfinedAssetErrorResponse({
            status: error.status,
            reason: 'untrusted_host',
            error: error.message,
            headOnly,
            extraHeaders: error.headers,
          })
        } else {
          result = buildConfinedAssetErrorResponse({
            status: 500,
            reason: 'confined_asset_unavailable',
            error: 'confined asset unavailable',
            headOnly,
          })
        }
      }
      res.writeHead(result.status, result.headers)
      res.end(result.body ?? undefined)
    }

    return { metadataHandler, bundleHandler, confinedAssetHandler }
  }

  function registerExtensionsRoutes(ctx, overrideConfig = {}) {
    const webServer = safeService(ctx, 'webServer')
    if (!webServer || typeof webServer.register !== 'function') {
      return () => {}
    }
    const effectiveConfig = { ...config, ...overrideConfig, ctx }
    const prefix = normalizeMountPrefix(effectiveConfig.mountPrefix)
    const { metadataHandler, bundleHandler, confinedAssetHandler } = createExtensionsHandlers(effectiveConfig)
    const mount = () => {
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
      const offConfined = webServer.register({
        kind: 'prefix',
        path: '/domain-packs',
        handler: confinedAssetHandler,
      })
      return () => {
        offConfined?.()
        offBundle?.()
        offMeta?.()
      }
    }
    if (typeof ctx?.effect === 'function') {
      return ctx.effect(mount, 'workbench domain extensions')
    }
    return mount()
  }

  return {
    createExtensionsHandlers,
    registerExtensionsRoutes,
  }
}
