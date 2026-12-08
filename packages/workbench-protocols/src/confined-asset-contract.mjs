/**
 * Shared pure protocol contract for ADR-0022 Confined Asset Routes and extended
 * static MIME allowlists (browser-safe, zero Node built-in dependencies).
 *
 * Shared by:
 *   - Electron desktop protocol handler (`apps/desktop/src/protocol-proxy.mjs`)
 *   - Electron domain-pack controller & manager (`apps/desktop/src/domain-packs/`)
 *   - Local `dsh` host parity route (`workbench/dsh/domain-pack-runtime.mjs`)
 *   - Workbench isolated panel init payload (`workbench/src/lib/session-stage/stage-context.ts`)
 */

export const CONFINED_ASSET_ROUTE_PREFIX = '/domain-packs/';
export const CONFINED_PACK_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const CONFINED_SLOT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export const CONFINED_ASSET_ALLOWED_METHODS = Object.freeze(['GET', 'HEAD']);
export const CONFINED_ASSET_SANDBOX_CSP = "default-src 'none'; sandbox";

export const CONFINED_MEDIA_MAX_BYTES = 64 * 1024 * 1024;
export const CONFINED_SCENE_JSON_MAX_BYTES = 4 * 1024 * 1024;

// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const MAX_WORKSPACE_ID_LENGTH = 128;

export const PANEL_MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.bin': 'application/octet-stream',
  '.wasm': 'application/wasm',
});

export const DATASET_ASSET_MIME_TYPES = Object.freeze({
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.bin': 'application/octet-stream',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.tsv': 'text/tab-separated-values; charset=utf-8',
  '.woff2': 'font/woff2',
});

export const WORKSPACE_MEDIA_MIME_TYPES = Object.freeze({
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.bin': 'application/octet-stream',
  '.wasm': 'application/wasm',
});

const WORKSPACE_FORBIDDEN_SEGMENTS = new Set([
  'node_modules',
  '.git',
  '.venv',
  '__pycache__',
]);

const LEDGER_SUBDIRS = new Set(['human-records', 'human-decisions']);

function lowercaseExtension(filename) {
  if (typeof filename !== 'string') return '';
  const dot = filename.lastIndexOf('.');
  if (dot <= 0 || dot === filename.length - 1) return '';
  return filename.slice(dot).toLowerCase();
}

export function normalizeConfinedWorkspaceId(raw) {
  if (typeof raw !== 'string') return null;
  if (!raw || raw !== raw.trim()) return null;
  if (raw.length > MAX_WORKSPACE_ID_LENGTH) return null;
  if (raw === '.' || raw === '..') return null;
  if (CONTROL_CHAR_RE.test(raw) || raw.includes('/') || raw.includes('\\')) return null;
  return raw;
}

export function isConfinedAssetRoutePathname(rawPathname) {
  return (
    typeof rawPathname === 'string' &&
    (rawPathname === '/domain-packs' || rawPathname.startsWith(CONFINED_ASSET_ROUTE_PREFIX))
  );
}

/**
 * Extract the raw pathname from an origin-form path or full URL without
 * running WHATWG URL dot-segment normalization, so `..`, `%2e%2e`, and `\`
 * traversal probes remain visible to `parseConfinedAssetPathname`.
 */
export function extractRawUrlPathname(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl) return null;
  let s = rawUrl;
  const hashIdx = s.indexOf('#');
  if (hashIdx >= 0) s = s.slice(0, hashIdx);
  const queryIdx = s.indexOf('?');
  if (queryIdx >= 0) s = s.slice(0, queryIdx);
  if (s.startsWith('/')) return s;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(s)) {
    const schemeEnd = s.indexOf('://') + 3;
    const slashIdx = s.indexOf('/', schemeEnd);
    return slashIdx < 0 ? '/' : s.slice(slashIdx);
  }
  return null;
}

/**
 * Parse and validate a `/domain-packs/<packId>/...` pathname into one of three
 * strictly confined read-only route classes:
 *   1. `panel`: `/domain-packs/<packId>/<relPath>`
 *   2. `dataset`: `/domain-packs/<packId>/datasets/<slotId>/<relPath>`
 *   3. `workspace-media` | `workspace-scene`: `/domain-packs/<packId>/workspace/<workspaceId>/<relPath>`
 */
export function parseConfinedAssetPathname(rawPathname) {
  if (typeof rawPathname !== 'string' || !rawPathname.startsWith(CONFINED_ASSET_ROUTE_PREFIX)) {
    return { ok: false, status: 404, reason: 'not_confined_asset_route' };
  }
  if (CONTROL_CHAR_RE.test(rawPathname) || rawPathname.includes('\\')) {
    return { ok: false, status: 403, reason: 'path_traversal' };
  }

  const rest = rawPathname.slice(CONFINED_ASSET_ROUTE_PREFIX.length);
  if (!rest) {
    return { ok: false, status: 404, reason: 'missing_pack_id' };
  }

  const rawSegments = rest.split('/');
  const decodedSegments = [];

  for (let i = 0; i < rawSegments.length; i += 1) {
    const rawSeg = rawSegments[i];
    // Allow trailing slash ONLY for `/domain-packs/<packId>/` -> panel `index.html`
    if (rawSeg === '' && i === 1 && rawSegments.length === 2) {
      decodedSegments.push('');
      continue;
    }
    if (rawSeg === '') {
      return { ok: false, status: 400, reason: 'empty_path_segment' };
    }
    let decoded;
    try {
      decoded = decodeURIComponent(rawSeg);
    } catch {
      return { ok: false, status: 400, reason: 'malformed_percent_encoding' };
    }
    if (
      !decoded ||
      decoded === '.' ||
      decoded === '..' ||
      decoded.includes('/') ||
      decoded.includes('\\') ||
      CONTROL_CHAR_RE.test(decoded)
    ) {
      return { ok: false, status: 403, reason: 'path_traversal' };
    }
    decodedSegments.push(decoded);
  }

  const packId = decodedSegments[0];
  if (!CONFINED_PACK_ID_RE.test(packId)) {
    return { ok: false, status: 400, reason: 'invalid_pack_id' };
  }

  if (decodedSegments.length === 1) {
    return { ok: false, status: 404, reason: 'missing_asset_path' };
  }

  const second = decodedSegments[1];

  // Route 2: Dataset slot read-only route
  if (second === 'datasets') {
    if (decodedSegments.length < 3) {
      return { ok: false, status: 404, reason: 'missing_slot_id' };
    }
    const slotId = decodedSegments[2];
    if (!CONFINED_SLOT_ID_RE.test(slotId)) {
      return { ok: false, status: 400, reason: 'invalid_slot_id' };
    }
    const fileSegments = decodedSegments.slice(3);
    if (fileSegments.length === 0) {
      return { ok: false, status: 404, reason: 'missing_dataset_asset_path' };
    }
    for (const seg of fileSegments) {
      if (seg.startsWith('.')) {
        return { ok: false, status: 403, reason: 'hidden_segment_forbidden' };
      }
    }
    const ext = lowercaseExtension(fileSegments[fileSegments.length - 1]);
    if (!Object.hasOwn(DATASET_ASSET_MIME_TYPES, ext)) {
      return { ok: false, status: 403, reason: 'disallowed_asset_type' };
    }
    return {
      ok: true,
      kind: 'dataset',
      packId,
      slotId,
      relPath: fileSegments.join('/'),
      segments: fileSegments,
      extension: ext,
      mimeType: DATASET_ASSET_MIME_TYPES[ext],
      maxBytes: CONFINED_MEDIA_MAX_BYTES,
      sandboxCsp: true,
    };
  }

  // Route 3: Workspace read-only media & confined scene JSON route
  if (second === 'workspace') {
    if (decodedSegments.length < 3) {
      return { ok: false, status: 404, reason: 'missing_workspace_id' };
    }
    const workspaceId = normalizeConfinedWorkspaceId(decodedSegments[2]);
    if (!workspaceId) {
      return { ok: false, status: 400, reason: 'invalid_workspace_id' };
    }
    const fileSegments = decodedSegments.slice(3);
    if (fileSegments.length === 0) {
      return { ok: false, status: 404, reason: 'missing_workspace_asset_path' };
    }

    // Explicit ledger isolation guard (ADR-0002 / ADR-0022)
    if (fileSegments[0] === '.phytory' && LEDGER_SUBDIRS.has(fileSegments[1])) {
      return { ok: false, status: 403, reason: 'ledger_path_forbidden' };
    }

    // Confined workspace scene JSON strictly under `.phytory/scenes/<rel>.json`
    if (fileSegments[0] === '.phytory' && fileSegments[1] === 'scenes') {
      const sceneTail = fileSegments.slice(2);
      if (sceneTail.length === 0) {
        return { ok: false, status: 404, reason: 'missing_scene_file' };
      }
      for (const seg of sceneTail) {
        if (seg.startsWith('.') || WORKSPACE_FORBIDDEN_SEGMENTS.has(seg)) {
          return { ok: false, status: 403, reason: 'workspace_path_forbidden' };
        }
      }
      const ext = lowercaseExtension(sceneTail[sceneTail.length - 1]);
      if (ext !== '.json') {
        return { ok: false, status: 403, reason: 'disallowed_asset_type' };
      }
      return {
        ok: true,
        kind: 'workspace-scene',
        packId,
        workspaceId,
        relPath: fileSegments.join('/'),
        segments: fileSegments,
        extension: '.json',
        mimeType: 'application/json; charset=utf-8',
        maxBytes: CONFINED_SCENE_JSON_MAX_BYTES,
        sandboxCsp: true,
      };
    }

    // Static workspace raster/3D/WASM media (no hidden dirs, no node_modules, no active docs)
    for (const seg of fileSegments) {
      if (seg.startsWith('.') || WORKSPACE_FORBIDDEN_SEGMENTS.has(seg)) {
        return { ok: false, status: 403, reason: 'workspace_path_forbidden' };
      }
    }
    const ext = lowercaseExtension(fileSegments[fileSegments.length - 1]);
    if (!Object.hasOwn(WORKSPACE_MEDIA_MIME_TYPES, ext)) {
      return { ok: false, status: 403, reason: 'disallowed_asset_type' };
    }
    return {
      ok: true,
      kind: 'workspace-media',
      packId,
      workspaceId,
      relPath: fileSegments.join('/'),
      segments: fileSegments,
      extension: ext,
      mimeType: WORKSPACE_MEDIA_MIME_TYPES[ext],
      maxBytes: CONFINED_MEDIA_MAX_BYTES,
      sandboxCsp: true,
    };
  }

  // Route 1: Pack static panel assets
  const fileSegments =
    decodedSegments.length === 2 && decodedSegments[1] === ''
      ? ['index.html']
      : decodedSegments.slice(1);
  for (const seg of fileSegments) {
    if (seg.startsWith('.')) {
      return { ok: false, status: 403, reason: 'hidden_segment_forbidden' };
    }
  }
  const ext = lowercaseExtension(fileSegments[fileSegments.length - 1]);
  if (!Object.hasOwn(PANEL_MIME_TYPES, ext)) {
    return { ok: false, status: 403, reason: 'disallowed_asset_type' };
  }
  return {
    ok: true,
    kind: 'panel',
    packId,
    relPath: fileSegments.join('/'),
    segments: fileSegments,
    extension: ext,
    mimeType: PANEL_MIME_TYPES[ext],
    maxBytes: CONFINED_MEDIA_MAX_BYTES,
    sandboxCsp: false,
  };
}

export function checkConfinedAssetSize(byteLength, maxBytes = CONFINED_MEDIA_MAX_BYTES) {
  if (!Number.isFinite(byteLength) || byteLength < 0) {
    return { ok: false, status: 400, reason: 'invalid_size', maxBytes };
  }
  if (byteLength > maxBytes) {
    return { ok: false, status: 413, reason: 'payload_too_large', maxBytes };
  }
  return { ok: true, status: 200 };
}

function normalizeOriginString(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const trimmed = raw.trim();
  if (trimmed === 'null') return 'null';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'phytory-app:') {
      return `${parsed.protocol}//${parsed.host}`.toLowerCase();
    }
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return `${parsed.protocol}//${parsed.host}`.toLowerCase();
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Validate `Origin` for read-only Confined Asset Routes.
 * Permits:
 *   - absent/empty Origin (same-origin navigation / non-CORS subresource)
 *   - opaque `"null"` Origin (from `<iframe sandbox="allow-scripts">`)
 *   - exact same-origin match against `expectedSameOrigin`
 * Rejects any arbitrary third-party origin (`https://evil.example`, etc.).
 */
export function isAllowedConfinedAssetOrigin(originHeader, expectedSameOrigin) {
  if (originHeader === null || originHeader === undefined || originHeader === '') {
    return true;
  }
  if (typeof originHeader !== 'string') return false;
  const trimmed = originHeader.trim();
  if (!trimmed || trimmed === 'null') return true;
  const normalizedOrigin = normalizeOriginString(trimmed);
  const normalizedExpected = normalizeOriginString(expectedSameOrigin);
  if (!normalizedOrigin || !normalizedExpected || normalizedExpected === 'null') {
    return false;
  }
  return normalizedOrigin === normalizedExpected;
}

/**
 * Defense-in-depth `Referer` check when `Origin` is absent.
 * Permits absent/empty/`"null"` Referer or exact same-origin URL; rejects remote origins.
 */
export function isAllowedConfinedAssetReferer(refererHeader, expectedSameOrigin) {
  if (refererHeader === null || refererHeader === undefined || refererHeader === '') {
    return true;
  }
  if (typeof refererHeader !== 'string') return false;
  const trimmed = refererHeader.trim();
  if (!trimmed || trimmed === 'null') return true;
  const normalizedExpected = normalizeOriginString(expectedSameOrigin);
  if (!normalizedExpected || normalizedExpected === 'null') return false;
  try {
    const parsed = new URL(trimmed);
    const refOrigin = `${parsed.protocol}//${parsed.host}`.toLowerCase();
    return refOrigin === normalizedExpected;
  } catch {
    return false;
  }
}

export function buildConfinedAssetResponseHeaders({
  mimeType,
  kind,
  byteLength = undefined,
}) {
  const headers = {
    'content-type': mimeType || 'application/octet-stream',
    'access-control-allow-origin': '*',
    'cross-origin-resource-policy': 'cross-origin',
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-store',
  };
  if (typeof byteLength === 'number' && Number.isFinite(byteLength) && byteLength >= 0) {
    headers['content-length'] = String(byteLength);
  }
  if (kind === 'dataset' || kind === 'workspace-media' || kind === 'workspace-scene') {
    headers['content-security-policy'] = CONFINED_ASSET_SANDBOX_CSP;
  }
  return headers;
}

export function extractPackIdFromIsolatedPanelUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed.startsWith(CONFINED_ASSET_ROUTE_PREFIX)) return null;
  const rest = trimmed.slice(CONFINED_ASSET_ROUTE_PREFIX.length);
  const slash = rest.indexOf('/');
  const candidate = slash < 0 ? rest : rest.slice(0, slash);
  return CONFINED_PACK_ID_RE.test(candidate) ? candidate : null;
}

/**
 * Build strictly relative confined asset route bases for `phytory:panel-init`.
 * Never returns host absolute filesystem paths.
 */
export function buildConfinedAssetBases({ packId, workspaceId = null }) {
  const cleanPackId = typeof packId === 'string' ? packId.trim() : '';
  if (!CONFINED_PACK_ID_RE.test(cleanPackId)) return null;
  const cleanWorkspaceId = normalizeConfinedWorkspaceId(workspaceId);
  return {
    panel: `/domain-packs/${cleanPackId}/`,
    datasets: `/domain-packs/${cleanPackId}/datasets/`,
    workspace: cleanWorkspaceId
      ? `/domain-packs/${cleanPackId}/workspace/${encodeURIComponent(cleanWorkspaceId)}/`
      : null,
  };
}
