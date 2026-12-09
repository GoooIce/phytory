/**
 * Transport-neutral ADR-0022 Confined Asset Route Resolver for MIT Base
 * (ADR-0008, ADR-0017, ADR-0022, ADR-0024).
 *
 * Single deep module owning the full Confined Asset Route policy pipeline behind
 * a narrow lookup adapter seam (`lookupPack`, `lookupWorkspaceRoot`, `isSafeMode`):
 *   1. Method fencing (`GET` / `HEAD` only; `405` with `allow: GET, HEAD` otherwise)
 *   2. Origin / Referer fencing (`null` opaque sandbox origin or exact same-origin; `403` otherwise)
 *   3. Raw pathname extraction & ADR-0022 route parsing (`panel`, `dataset`, `workspace-media`, `workspace-scene`)
 *   4. Global safe-mode & per-pack disabled-status gating (`403`)
 *   5. Fail-closed dataset slot allowlist & verified binding authorization (`403`)
 *   6. Confined disk read via Hardened Local-FS Kernel (`'reject-all'` symlink policy, byte caps, `headOnly`)
 *   7. Uniform Desktop/Web response headers and Q9 minimal JSON `{ error }` envelopes
 *      (empty body on `HEAD`, mandatory `cache-control: no-store` and `x-content-type-options: nosniff`).
 *
 * IMPORTANT: Node-only module (`node:path` + `confined-asset-fs.mjs`). Do NOT import
 * from browser-bundled workbench UI code.
 */
import { join } from 'node:path';
import {
  CONFINED_ASSET_ALLOWED_METHODS,
  buildConfinedAssetResponseHeaders,
  extractRawUrlPathname,
  isAllowedConfinedAssetOrigin,
  isAllowedConfinedAssetReferer,
  parseConfinedAssetPathname,
} from './confined-asset-contract.mjs';
import { readConfinedRootAsset } from './confined-asset-fs.mjs';

export const CONFINED_ASSET_ROUTE_CONTRACT_VERSION = '2.0.0';

export const CONFINED_ASSET_DISABLED_PACK_STATUSES = Object.freeze([
  'disabled',
  'incompatible_disabled',
  'conflict_disabled',
  'corrupt_disabled',
  'safe_mode_disabled',
]);

const DISABLED_PACK_STATUS_SET = new Set(CONFINED_ASSET_DISABLED_PACK_STATUSES);

/**
 * Verify that an imported host runtime module advertises the current ADR-0022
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
 * Construct a transport-neutral Q9 error response with uniform headers and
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

function hasDeclaredDatasetSlot(declaredDatasetSlots, slotId) {
  if (declaredDatasetSlots instanceof Set) {
    return declaredDatasetSlots.has(slotId);
  }
  if (Array.isArray(declaredDatasetSlots)) {
    return declaredDatasetSlots.some((entry) => typeof entry === 'string' && entry.trim() === slotId);
  }
  return false;
}

function extractBindingPath(rawBinding) {
  if (typeof rawBinding === 'string') {
    const trimmed = rawBinding.trim();
    return trimmed || null;
  }
  if (rawBinding && typeof rawBinding === 'object' && typeof rawBinding.path === 'string') {
    const trimmed = rawBinding.path.trim();
    return trimmed || null;
  }
  return null;
}

function resolvePackPanelRoot(pack) {
  if (typeof pack.panelRootDir === 'string' && pack.panelRootDir.trim()) {
    return pack.panelRootDir.trim();
  }
  if (typeof pack.versionDir === 'string' && pack.versionDir.trim()) {
    return join(pack.versionDir.trim(), 'panel');
  }
  return null;
}

/**
 * Create a transport-neutral ADR-0022 Confined Asset Route resolver consuming a
 * narrow host lookup adapter (`lookupPack`, `lookupWorkspaceRoot`, `isSafeMode`).
 */
export function createConfinedAssetResolver(adapter = {}) {
  const safeAdapter = adapter && typeof adapter === 'object' ? adapter : {};
  const {
    lookupPack = null,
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

      if (typeof lookupPack !== 'function') {
        return buildConfinedAssetErrorResponse({
          status: 404,
          reason: 'pack_not_found',
          headOnly,
        });
      }

      const pack = await lookupPack(parsed.packId);
      if (!pack || typeof pack !== 'object') {
        return buildConfinedAssetErrorResponse({
          status: 404,
          reason: 'pack_not_found',
          headOnly,
        });
      }

      if (pack.safeMode === true || pack.status === 'safe_mode_disabled') {
        return buildConfinedAssetErrorResponse({
          status: 403,
          reason: 'safe_mode_active',
          headOnly,
        });
      }

      if (
        pack.disabled === true
        || pack.enabled === false
        || (typeof pack.status === 'string' && DISABLED_PACK_STATUS_SET.has(pack.status))
      ) {
        return buildConfinedAssetErrorResponse({
          status: 403,
          reason: 'pack_disabled',
          headOnly,
        });
      }

      let targetRoot = null;
      if (parsed.kind === 'panel') {
        targetRoot = resolvePackPanelRoot(pack);
        if (!targetRoot) {
          return buildConfinedAssetErrorResponse({
            status: 404,
            reason: 'pack_unavailable',
            headOnly,
          });
        }
      } else if (parsed.kind === 'dataset') {
        if (!hasDeclaredDatasetSlot(pack.declaredDatasetSlots, parsed.slotId)) {
          return buildConfinedAssetErrorResponse({
            status: 403,
            reason: 'undeclared_dataset_slot',
            headOnly,
          });
        }

        let rawBinding = null;
        if (typeof pack.lookupDatasetSlot === 'function') {
          try {
            rawBinding = await pack.lookupDatasetSlot(parsed.slotId);
          } catch {
            rawBinding = null;
          }
        } else if (
          pack.datasetBindings
          && typeof pack.datasetBindings === 'object'
          && Object.hasOwn(pack.datasetBindings, parsed.slotId)
        ) {
          rawBinding = pack.datasetBindings[parsed.slotId];
        }

        targetRoot = extractBindingPath(rawBinding);
        if (!targetRoot) {
          return buildConfinedAssetErrorResponse({
            status: 403,
            reason: 'dataset_slot_unverified',
            headOnly,
          });
        }
      } else if (parsed.kind === 'workspace-media' || parsed.kind === 'workspace-scene') {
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
        let workspaceRoot = null;
        try {
          workspaceRoot = await wsLookup(parsed.workspaceId);
        } catch {
          workspaceRoot = null;
        }
        if (typeof workspaceRoot !== 'string' || !workspaceRoot.trim()) {
          return buildConfinedAssetErrorResponse({
            status: 404,
            reason: 'workspace_not_found',
            headOnly,
          });
        }
        targetRoot = workspaceRoot.trim();
      } else {
        return buildConfinedAssetErrorResponse({
          status: 404,
          reason: 'unsupported_route_kind',
          headOnly,
        });
      }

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
