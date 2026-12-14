/**
 * Host `dsh` HTTP route registrar for Confined Workspace Asset Routes
 * (`GET/HEAD /workspace-assets/<workspaceId>/*`, ADR-0022 / ADR-0024 / ADR-0034).
 *
 * Wraps the transport-neutral `createConfinedAssetResolver` so browser dev (`dsh web`)
 * and Desktop (`phytory-app://app/workspace-assets/...`) enforce byte-identical
 * `realpath` + `REJECT_ALL` symlink confinement, sandbox CSP headers, and error envelopes.
 */
import {
  CONFINED_ASSET_ROUTE_CONTRACT_VERSION,
  buildConfinedAssetErrorResponse,
  createConfinedAssetResolver,
} from '../../packages/workbench-protocols/src/confined-asset-resolver.mjs'
import {
  HostRouteError,
  assertTrustedRequestHost,
  safeService,
  trustedHostSet,
} from './host-utils.mjs'

export { CONFINED_ASSET_ROUTE_CONTRACT_VERSION }

export function createConfinedAssetsHandler(ctx, config = {}) {
  const trusted = trustedHostSet(config.trustedHosts)
  const resolver = createConfinedAssetResolver({
    isSafeMode: typeof config.isSafeMode === 'function'
      ? config.isSafeMode
      : () => Boolean(config.safeMode),
    lookupWorkspaceRoot: async (workspaceId) => {
      if (typeof config.resolveArtifactScopeRoot === 'function') {
        const resolvedScope = await config.resolveArtifactScopeRoot(workspaceId)
        if (typeof resolvedScope === 'string' && resolvedScope.trim()) return resolvedScope.trim()
      }
      if (typeof config.resolveWorkspaceRootById === 'function') {
        const resolvedWs = await config.resolveWorkspaceRootById(workspaceId)
        return typeof resolvedWs === 'string' && resolvedWs.trim() ? resolvedWs.trim() : null
      }
      const registry = safeService(ctx, 'workspaceRegistry')
      const ws = typeof registry?.get === 'function' ? registry.get(workspaceId) : null
      return typeof ws?.path === 'string' && ws.path.trim() ? ws.path.trim() : null
    },
  })

  return async function handleConfinedWorkspaceAsset(req, res) {
    const headOnly = req.method === 'HEAD'
    let result
    try {
      const host = assertTrustedRequestHost(req, trusted)
      const protocol = req.socket?.encrypted ? 'https:' : 'http:'
      const expectedSameOrigin = `${protocol}//${host.host}`
      result = await resolver.resolve({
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
}

export function registerConfinedAssetsRoutes(ctx, config = {}) {
  const webServer = safeService(ctx, 'webServer')
  if (!webServer || typeof webServer.register !== 'function') {
    return () => {}
  }
  const handler = createConfinedAssetsHandler(ctx, config)
  const mount = () => webServer.register({
    kind: 'prefix',
    path: '/workspace-assets',
    handler,
  })
  if (typeof ctx?.effect === 'function') {
    return ctx.effect(mount, 'workbench confined workspace assets')
  }
  return mount()
}
