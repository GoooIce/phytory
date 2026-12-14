/**
 * Shared pure protocol contract for workspace-confined read-only asset routes
 * and static MIME allowlists (browser-safe, zero Node built-in dependencies;
 * ADR-0022 / ADR-0034).
 *
 * Shared by:
 *   - Electron desktop protocol handler (`apps/desktop/src/protocol-proxy.mjs`)
 *   - Local `dsh` host confined workspace asset route (`workbench/dsh/`)
 *   - Workbench isolated panel / micro-app artifact init payload (`workbench/src/`)
 */

export const CONFINED_ASSET_ROUTE_PREFIX = '/workspace-assets/';
export const CONFINED_ARTIFACT_ID_RE = /^[a-z0-9][a-z0-9._-]{0,127}$/i;

export const CONFINED_ASSET_ALLOWED_METHODS = Object.freeze(['GET', 'HEAD']);
export const CONFINED_ASSET_SANDBOX_CSP = "default-src 'none'; sandbox";

const DESKTOP_CONFINED_ASSET_SOURCE = 'phytory-app://app/workspace-assets/';

export function buildConfinedArtifactOfflineCsp(expectedSameOrigin = null) {
  const normalizedExpected = normalizeOriginString(expectedSameOrigin);
  const sources = [];
  if (
    normalizedExpected
    && normalizedExpected !== 'null'
    && normalizedExpected !== 'phytory-app://app'
  ) {
    sources.push(`${normalizedExpected}${CONFINED_ASSET_ROUTE_PREFIX}`);
  }
  sources.push(DESKTOP_CONFINED_ASSET_SOURCE);
  const hostAssetSources = sources.join(' ');
  return [
    "default-src 'none'",
    `script-src ${hostAssetSources} 'unsafe-inline' 'wasm-unsafe-eval' blob:`,
    `style-src ${hostAssetSources} 'unsafe-inline'`,
    `img-src ${hostAssetSources} data: blob:`,
    `font-src ${hostAssetSources} data:`,
    `media-src ${hostAssetSources} data: blob:`,
    "connect-src 'none'",
    'worker-src blob:',
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-src 'none'",
  ].join('; ');
}

export const CONFINED_ARTIFACT_OFFLINE_CSP = buildConfinedArtifactOfflineCsp();

export const CONFINED_RUNTIME_WORKSPACE_ID = '__runtime__';
export const CONFINED_RUNTIME_ASSETS = Object.freeze({
  'phytory-artifact-bridge.js': 'text/javascript; charset=utf-8',
  'phytory-artifact-base.css': 'text/css; charset=utf-8',
  'phytory-offline-viz.js': 'text/javascript; charset=utf-8',
});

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
  '.csv': 'text/csv; charset=utf-8',
  '.tsv': 'text/tab-separated-values; charset=utf-8',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.obj': 'model/obj',
  '.stl': 'model/stl',
  '.pdb': 'chemical/x-pdb',
  '.bin': 'application/octet-stream',
  '.wasm': 'application/wasm',
});

export const WORKSPACE_MEDIA_MIME_TYPES = Object.freeze({
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.csv': 'text/csv; charset=utf-8',
  '.tsv': 'text/tab-separated-values; charset=utf-8',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.obj': 'model/obj',
  '.stl': 'model/stl',
  '.pdb': 'chemical/x-pdb',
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

export function normalizeConfinedArtifactId(raw) {
  if (typeof raw !== 'string') return null;
  if (!raw || raw !== raw.trim()) return null;
  if (!CONFINED_ARTIFACT_ID_RE.test(raw)) return null;
  return raw;
}

export function isConfinedAssetRoutePathname(rawPathname) {
  return (
    typeof rawPathname === 'string' &&
    (rawPathname === '/workspace-assets' || rawPathname.startsWith(CONFINED_ASSET_ROUTE_PREFIX))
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
 * Parse and validate a `/workspace-assets/<workspaceId>/...` pathname into one of three
 * strictly confined read-only workspace route classes:
 *   1. `workspace-artifact`: `/workspace-assets/<workspaceId>/.phytory/artifacts/<artifactId>/<relPath>`
 *   2. `workspace-scene`: `/workspace-assets/<workspaceId>/.phytory/scenes/<rel>.json`
 *   3. `workspace-media`: `/workspace-assets/<workspaceId>/<relPath>`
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
    return { ok: false, status: 404, reason: 'missing_workspace_id' };
  }

  const rawSegments = rest.split('/');
  const decodedSegments = [];

  for (let i = 0; i < rawSegments.length; i += 1) {
    const rawSeg = rawSegments[i];
    // Allow trailing slash ONLY for `/workspace-assets/<workspaceId>/.phytory/artifacts/<artifactId>/` -> `index.html`
    if (
      rawSeg === ''
      && i === rawSegments.length - 1
      && rawSegments.length === 5
      && decodedSegments[1] === '.phytory'
      && decodedSegments[2] === 'artifacts'
    ) {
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

  const workspaceId = normalizeConfinedWorkspaceId(decodedSegments[0]);
  if (!workspaceId) {
    return { ok: false, status: 400, reason: 'invalid_workspace_id' };
  }

  const fileSegments = decodedSegments.slice(1);
  if (fileSegments.length === 0) {
    return { ok: false, status: 404, reason: 'missing_workspace_asset_path' };
  }

  // Route 0: Built-in offline runtime scripts/styles (`/workspace-assets/__runtime__/<assetName>`)
  if (workspaceId === CONFINED_RUNTIME_WORKSPACE_ID) {
    if (fileSegments.length !== 1 || !Object.hasOwn(CONFINED_RUNTIME_ASSETS, fileSegments[0])) {
      return { ok: false, status: 404, reason: 'runtime_asset_not_found' };
    }
    const assetName = fileSegments[0];
    const ext = lowercaseExtension(assetName);
    return {
      ok: true,
      kind: 'runtime-asset',
      workspaceId,
      assetName,
      relPath: `${CONFINED_RUNTIME_WORKSPACE_ID}/${assetName}`,
      segments: [assetName],
      extension: ext,
      mimeType: CONFINED_RUNTIME_ASSETS[assetName],
      maxBytes: CONFINED_SCENE_JSON_MAX_BYTES,
      sandboxCsp: true,
    };
  }

  // Explicit ledger isolation guard (ADR-0002 / ADR-0022 / ADR-0034)
  if (fileSegments[0] === '.phytory' && LEDGER_SUBDIRS.has(fileSegments[1])) {
    return { ok: false, status: 403, reason: 'ledger_path_forbidden' };
  }

  // Route 1: Confined workspace generative micro-app / exploration artifact under `.phytory/artifacts/<artifactId>/...`
  if (fileSegments[0] === '.phytory' && fileSegments[1] === 'artifacts') {
    if (fileSegments.length < 3) {
      return { ok: false, status: 404, reason: 'missing_artifact_id' };
    }
    const artifactId = normalizeConfinedArtifactId(fileSegments[2]);
    if (!artifactId) {
      return { ok: false, status: 400, reason: 'invalid_artifact_id' };
    }
    const rawTail = fileSegments.slice(3);
    if (rawTail.length === 0) {
      return { ok: false, status: 404, reason: 'missing_artifact_asset_path' };
    }
    const artifactTail = rawTail.length === 1 && rawTail[0] === '' ? ['index.html'] : rawTail;
    for (const seg of artifactTail) {
      if (seg.startsWith('.') || WORKSPACE_FORBIDDEN_SEGMENTS.has(seg)) {
        return { ok: false, status: 403, reason: 'hidden_segment_forbidden' };
      }
    }
    const ext = lowercaseExtension(artifactTail[artifactTail.length - 1]);
    if (!Object.hasOwn(PANEL_MIME_TYPES, ext)) {
      return { ok: false, status: 403, reason: 'disallowed_asset_type' };
    }
    const resolvedSegments = ['.phytory', 'artifacts', artifactId, ...artifactTail];
    return {
      ok: true,
      kind: 'workspace-artifact',
      workspaceId,
      artifactId,
      relPath: resolvedSegments.join('/'),
      segments: resolvedSegments,
      extension: ext,
      mimeType: PANEL_MIME_TYPES[ext],
      maxBytes: CONFINED_MEDIA_MAX_BYTES,
      sandboxCsp: false,
    };
  }

  // Route 2: Confined workspace scene JSON strictly under `.phytory/scenes/<rel>.json`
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
      workspaceId,
      relPath: fileSegments.join('/'),
      segments: fileSegments,
      extension: '.json',
      mimeType: 'application/json; charset=utf-8',
      maxBytes: CONFINED_SCENE_JSON_MAX_BYTES,
      sandboxCsp: true,
    };
  }

  // Route 3: Static workspace raster/3D/WASM media (no hidden dirs, no node_modules, no active docs)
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
    workspaceId,
    relPath: fileSegments.join('/'),
    segments: fileSegments,
    extension: ext,
    mimeType: WORKSPACE_MEDIA_MIME_TYPES[ext],
    maxBytes: CONFINED_MEDIA_MAX_BYTES,
    sandboxCsp: true,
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
  expectedSameOrigin = null,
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
  if (kind === 'workspace-artifact') {
    headers['content-security-policy'] = buildConfinedArtifactOfflineCsp(expectedSameOrigin);
  } else if (kind === 'workspace-media' || kind === 'workspace-scene' || kind === 'runtime-asset') {
    headers['content-security-policy'] = CONFINED_ASSET_SANDBOX_CSP;
  }
  return headers;
}

/**
 * Build strictly relative confined workspace asset route bases for `phytory:panel-init`.
 * Never returns host absolute filesystem paths.
 */
export function buildConfinedAssetBases({ workspaceId, artifactId = null } = {}) {
  const cleanWorkspaceId = normalizeConfinedWorkspaceId(workspaceId);
  if (!cleanWorkspaceId) return null;
  const encodedWs = encodeURIComponent(cleanWorkspaceId);
  const cleanArtifactId = normalizeConfinedArtifactId(artifactId);
  return {
    workspace: `/workspace-assets/${encodedWs}/`,
    artifact: cleanArtifactId
      ? `/workspace-assets/${encodedWs}/.phytory/artifacts/${encodeURIComponent(cleanArtifactId)}/`
      : null,
  };
}
