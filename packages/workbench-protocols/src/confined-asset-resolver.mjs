/**
 * Transport-neutral Workspace Confined Asset Route Resolver for MIT Base
 * (ADR-0008, ADR-0022, ADR-0024, ADR-0034).
 *
 * Single deep module owning the full Confined Asset Route policy pipeline behind
 * a narrow workspace lookup adapter seam (`lookupWorkspaceRoot`, `isSafeMode`):
 *   1. Method fencing (`GET` / `HEAD` only; `405` with `allow: GET, HEAD` otherwise)
 *   2. Origin / Referer fencing (`null` opaque sandbox origin or exact same-origin; `403` otherwise)
 *   3. Raw pathname extraction & confined workspace route parsing (`workspace-artifact`, `workspace-media`, `workspace-scene`)
 *   4. Global safe-mode gating (`403`)
 *   5. Workspace root resolution (`403` when unavailable, `404` when workspaceId unknown)
 *   6. Confined disk read via Hardened Local-FS Kernel (`'reject-all'` symlink policy, byte caps, `headOnly`)
 *   7. Uniform Desktop/Web response headers and minimal JSON `{ error }` envelopes
 *      (empty body on `HEAD`, mandatory `cache-control: no-store` and `x-content-type-options: nosniff`).
 *
 * IMPORTANT: Node-only module (`confined-asset-fs.mjs`). Do NOT import
 * from browser-bundled workbench UI code.
 */
import {
  CONFINED_ASSET_ALLOWED_METHODS,
  buildConfinedAssetResponseHeaders,
  extractRawUrlPathname,
  isAllowedConfinedAssetOrigin,
  isAllowedConfinedAssetReferer,
  parseConfinedAssetPathname,
} from './confined-asset-contract.mjs';
import { readConfinedRootAsset } from './confined-asset-fs.mjs';
import { getConfinedRuntimeAssetSource } from './generative-artifact-contract.mjs';

export const CONFINED_ASSET_ROUTE_CONTRACT_VERSION = '3.0.0';

/**
 * Verify that an imported host runtime module advertises the current
 * Confined Asset Route capability contract without brittle source-string probing.
 */
export function hasConfinedAssetRouteCapability(runtimeModule) {
  return Boolean(
    runtimeModule
    && typeof runtimeModule === 'object'
    && typeof runtimeModule.CONFINED_ASSET_ROUTE_CONTRACT_VERSION === 'string'
    && runtimeModule.CONFINED_ASSET_ROUTE_CONTRACT_VERSION === CONFINED_ASSET_ROUTE_CONTRACT_VERSION,
  );
}

/**
 * Construct a transport-neutral error response with uniform headers and
 * minimal JSON `{ error }` envelope (or empty `null` body on `HEAD`).
 */
export function buildConfinedAssetErrorResponse({
  status = 500,
  reason = 'confined_asset_unavailable',
  error = undefined,
  headOnly = false,
  extraHeaders = {},
} = {}) {
  const normalizedStatus = Number.isInteger(status) && status >= 400 && status <= 599 ? status : 500;
  const normalizedReason = typeof reason === 'string' && reason.trim() ? reason.trim() : 'confined_asset_unavailable';
  const message = typeof error === 'string' && error.trim() ? error.trim() : normalizedReason;

  const headers = {};
  if (extraHeaders && typeof extraHeaders === 'object') {
    for (const [key, value] of Object.entries(extraHeaders)) {
      if (typeof key === 'string' && key.trim() && value !== undefined && value !== null) {
        headers[key.toLowerCase()] = String(value);
      }
    }
  }
  headers['content-type'] = 'application/json; charset=utf-8';
  headers['cache-control'] = 'no-store';
  headers['x-content-type-options'] = 'nosniff';

  const body = headOnly ? null : Buffer.from(JSON.stringify({ error: message }), 'utf8');
  return {
    ok: false,
    status: normalizedStatus,
    reason: normalizedReason,
    error: message,
    headers,
    body,
    byteLength: body ? body.length : 0,
  };
}

/**
 * Create a transport-neutral Confined Asset Route resolver consuming a
 * narrow host lookup adapter (`lookupWorkspaceRoot`, `isSafeMode`).
 */
export function createConfinedAssetResolver(adapter = {}) {
  const safeAdapter = adapter && typeof adapter === 'object' ? adapter : {};
  const {
    lookupWorkspaceRoot = null,
    isSafeMode = null,
    safeMode = false,
    readRootAsset = readConfinedRootAsset,
  } = safeAdapter;

  async function resolve(rawRequest = {}) {
    const req = rawRequest && typeof rawRequest === 'object' ? rawRequest : {};
    const method = typeof req.method === 'string' ? req.method : '';

    if (!CONFINED_ASSET_ALLOWED_METHODS.includes(method)) {
      return buildConfinedAssetErrorResponse({
        status: 405,
        reason: 'method_not_allowed',
        headOnly: false,
        extraHeaders: { allow: CONFINED_ASSET_ALLOWED_METHODS.join(', ') },
      });
    }

    const headOnly = method === 'HEAD';

    try {
      const origin = req.origin;
      const referer = req.referer;
      const expectedSameOrigin = req.expectedSameOrigin;

      if (!isAllowedConfinedAssetOrigin(origin, expectedSameOrigin)) {
        return buildConfinedAssetErrorResponse({
          status: 403,
          reason: 'untrusted_origin',
          headOnly,
        });
      }
      if (!origin && !isAllowedConfinedAssetReferer(referer, expectedSameOrigin)) {
        return buildConfinedAssetErrorResponse({
          status: 403,
          reason: 'untrusted_referer',
          headOnly,
        });
      }

      const rawPathname =
        typeof req.rawPathname === 'string'
          ? req.rawPathname
          : extractRawUrlPathname(req.rawUrl);
      if (!rawPathname) {
        return buildConfinedAssetErrorResponse({
          status: 400,
          reason: 'invalid_request_url',
          headOnly,
        });
      }

      const parsed = parseConfinedAssetPathname(rawPathname);
      if (!parsed.ok) {
        return buildConfinedAssetErrorResponse({
          status: parsed.status,
          reason: parsed.reason,
          headOnly,
        });
      }

      const globalSafeMode =
        typeof isSafeMode === 'function' ? Boolean(await isSafeMode()) : Boolean(safeMode);
      if (globalSafeMode) {
        return buildConfinedAssetErrorResponse({
          status: 403,
          reason: 'safe_mode_active',
          headOnly,
        });
      }

      if (parsed.kind === 'runtime-asset') {
        const runtimeSource = getConfinedRuntimeAssetSource(parsed.assetName);
        if (typeof runtimeSource !== 'string') {
          return buildConfinedAssetErrorResponse({
            status: 404,
            reason: 'runtime_asset_not_found',
            headOnly,
          });
        }
        const bodyBuffer = Buffer.from(runtimeSource, 'utf8');
        const headers = buildConfinedAssetResponseHeaders({
          mimeType: parsed.mimeType,
          kind: parsed.kind,
          byteLength: bodyBuffer.byteLength,
          expectedSameOrigin,
        });
        return {
          ok: true,
          status: 200,
          kind: parsed.kind,
          mimeType: parsed.mimeType,
          byteLength: bodyBuffer.byteLength,
          sandboxCsp: parsed.sandboxCsp,
          headers,
          body: headOnly ? null : bodyBuffer,
        };
      }

      const wsLookup =
        typeof req.lookupWorkspaceRoot === 'function'
          ? req.lookupWorkspaceRoot
          : lookupWorkspaceRoot;
      if (typeof wsLookup !== 'function') {
        return buildConfinedAssetErrorResponse({
          status: 403,
          reason: 'workspace_resolver_unavailable',
          headOnly,
        });
      }

      const workspaceRoot = await wsLookup(parsed.workspaceId);
      if (typeof workspaceRoot !== 'string' || !workspaceRoot.trim()) {
        return buildConfinedAssetErrorResponse({
          status: 404,
          reason: 'workspace_not_found',
          headOnly,
        });
      }
      const targetRoot = workspaceRoot.trim();

      const asset = await readRootAsset({
        rootDir: targetRoot,
        segments: parsed.segments,
        mimeType: parsed.mimeType,
        maxBytes: parsed.maxBytes,
        headOnly,
      });
      if (!asset || !asset.ok) {
        return buildConfinedAssetErrorResponse({
          status: asset?.status || 404,
          reason: asset?.reason || 'confined_asset_rejected',
          headOnly,
        });
      }

      const mimeType = asset.mimeType || parsed.mimeType;
      const byteLength =
        typeof asset.byteLength === 'number'
          ? asset.byteLength
          : (asset.body?.byteLength ?? 0);
      const headers = buildConfinedAssetResponseHeaders({
        mimeType,
        kind: parsed.kind,
        byteLength,
        expectedSameOrigin,
      });

      return {
        ok: true,
        status: 200,
        kind: parsed.kind,
        mimeType,
        byteLength,
        sandboxCsp: parsed.sandboxCsp,
        headers,
        body: headOnly ? null : asset.body,
      };
    } catch {
      return buildConfinedAssetErrorResponse({
        status: 500,
        reason: 'confined_asset_unavailable',
        headOnly,
      });
    }
  }

  return Object.freeze({ resolve });
}
