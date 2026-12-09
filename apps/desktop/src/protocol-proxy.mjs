/**
 * Privileged protocol handler (`phytory-app://app/` and `phytory-app://shell/`)
 * with main-process-exclusive host authentication cookie and D6 isolated
 * domain panel static asset routing (`phytory-app://app/domain-packs/<packId>/*`).
 */
import { extname } from 'node:path';
import {
  buildConfinedAssetResponseHeaders,
  extractRawUrlPathname,
  isAllowedConfinedAssetOrigin,
  isAllowedConfinedAssetReferer,
  isConfinedAssetRoutePathname,
  parseConfinedAssetPathname,
} from '../../../packages/workbench-protocols/src/confined-asset-contract.mjs';
import {
  DESKTOP_APP_ORIGIN,
  DESKTOP_APP_SCHEME,
  DESKTOP_SHELL_ORIGIN,
} from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';
import {
  SYMLINK_POLICIES,
  readConfinedFile,
} from '../../../packages/workbench-protocols/src/hardened-local-fs.mjs';

const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
});

const WITHHELD_RESPONSE_HEADERS = [
  'set-cookie',
  'content-encoding',
  'content-length',
  'transfer-encoding',
  'connection',
  'keep-alive',
  'te',
  'trailer',
  'upgrade',
  'proxy-authenticate',
  'proxy-authorization',
];

const SHELL_BOOT_STUB = '<script>globalThis.__DSH_BOOT_READY__ = Promise.withResolvers()</script>';

export function normalizeLoopbackDevOrigin(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.username || parsed.password) return null;
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

export function buildTransportStubScript(hostBaseUrl, { workbenchDevOrigin = null } = {}) {
  const streamBaseUrl = new URL(hostBaseUrl).origin;
  const devOrigin = normalizeLoopbackDevOrigin(workbenchDevOrigin);
  const payload = devOrigin ? { streamBaseUrl, workbenchDevOrigin: devOrigin } : { streamBaseUrl };
  return `<script>globalThis.__DSH_TRANSPORT__ = Object.freeze(${JSON.stringify(payload)});</script>`;
}

function injectHeadSnippet(html, snippet) {
  let next = html.replace(/<title>\s*DeepSeek Harness\s*<\/title>/i, '<title>Phytory 禾络</title>');
  if (!snippet) return next;
  const headMatch = /<head(?:\s[^>]*)?>/i.exec(next);
  if (headMatch) {
    const insertAt = headMatch.index + headMatch[0].length;
    return `${next.slice(0, insertAt)}${snippet}${next.slice(insertAt)}`;
  }
  return `${snippet}${next}`;
}

export function privilegedSchemeSpec() {
  return [
    {
      scheme: DESKTOP_APP_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
        stream: true,
        codeCache: true,
      },
    },
  ];
}

export async function authenticateHostSession(authenticatedUrl, { fetchFn = globalThis.fetch } = {}) {
  const response = await fetchFn(authenticatedUrl, { redirect: 'manual' });
  const cookieHeader = response.headers.get('set-cookie');
  await response.body?.cancel();
  if (response.status !== 303 || !cookieHeader) {
    throw new Error(`Desktop host authentication failed (status=${response.status})`);
  }
  const semi = cookieHeader.indexOf(';');
  return semi < 0 ? cookieHeader : cookieHeader.slice(0, semi);
}

async function serveDirectoryAsset(
  request,
  rootDir,
  { injectBootStub = false, hostBaseUrl = null, workbenchDevOrigin = null } = {},
) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response(null, { status: 405 });
  }
  const url = new URL(request.url);
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return new Response(null, { status: 400 });
  }
  const cleanPath = pathname === '/' ? '/index.html' : pathname;
  const asset = await readConfinedFile({
    rootDir,
    relativePath: cleanPath,
    symlinkPolicy: SYMLINK_POLICIES.REJECT_ALL,
    allowLeadingSlash: true,
  });
  if (!asset.ok) {
    return new Response(null, { status: asset.status });
  }
  const headSnippet =
    injectBootStub && cleanPath === '/index.html'
      ? `${hostBaseUrl ? buildTransportStubScript(hostBaseUrl, { workbenchDevOrigin }) : ''}${SHELL_BOOT_STUB}`
      : '';
  const content = headSnippet
    ? injectHeadSnippet(asset.body.toString('utf8'), headSnippet)
    : new Uint8Array(asset.body);

  return new Response(request.method === 'HEAD' ? null : content, {
    status: 200,
    headers: {
      'content-type': MIME_TYPES[extname(asset.target).toLowerCase()] ?? 'application/octet-stream',
      'cache-control': 'no-store',
    },
  });
}

/**
 * Forward authenticated requests from `phytory-app://app/*` to loopback `hostBaseUrl`,
 * holding the Host session cookie exclusively inside Electron main.
 */
export async function forwardToLoopbackHost(
  request,
  hostBaseUrl,
  hostCookie,
  { workbenchDevOrigin = null, fetchFn = globalThis.fetch } = {},
) {
  const source = new URL(request.url);
  const origin = request.headers.get('origin');
  if (origin !== null && origin !== DESKTOP_APP_ORIGIN) {
    return new Response(null, { status: 403 });
  }
  const target = new URL(hostBaseUrl);
  target.pathname = source.pathname;
  target.search = source.search;

  const headers = new Headers(request.headers);
  for (const name of ['host', 'origin', 'cookie', 'sec-fetch-site']) {
    headers.delete(name);
  }
  headers.set('origin', target.origin);
  headers.set('cookie', hostCookie);

  const response = await fetchFn(target, {
    method: request.method,
    headers,
    body: request.method === 'GET' || request.method === 'HEAD' ? undefined : request.body,
    signal: request.signal,
    duplex: request.method === 'GET' || request.method === 'HEAD' ? undefined : 'half',
    redirect: 'manual',
  });

  const outgoing = new Headers(response.headers);
  for (const name of WITHHELD_RESPONSE_HEADERS) {
    outgoing.delete(name);
  }
  if (source.pathname.startsWith('/plugins/') || source.pathname.startsWith('/thoughtdag/')) {
    outgoing.set('cache-control', 'no-store');
  }
  const contentType = outgoing.get('content-type') ?? '';
  if (
    request.method === 'GET' &&
    response.status >= 200 &&
    response.status < 300 &&
    contentType.toLowerCase().includes('text/html')
  ) {
    const html = await response.text();
    const patchedHtml = injectHeadSnippet(html, buildTransportStubScript(hostBaseUrl, { workbenchDevOrigin }));
    return new Response(patchedHtml, { status: response.status, headers: outgoing });
  }
  return new Response(response.body, { status: response.status, headers: outgoing });
}

function confinedErrorResponse(status, extraHeaders = {}) {
  return new Response(null, {
    status,
    headers: {
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      ...extraHeaders,
    },
  });
}

export function createDesktopProtocolHandler({
  shellDir,
  webRootDir = null,
  getHostSession, // () => { baseUrl, cookie } | null
  resolveDomainPackAsset = null, // async (packId, relPath) => { body, mimeType } | null
  resolveConfinedAsset = null, // async (rawPathname, { resolveWorkspaceRootById, headOnly, parsedRoute }) => { ok, status, body, byteLength, mimeType, kind }
  resolveWorkspaceRootById = null, // async (workspaceId) => string | null
  workbenchDevOrigin = null,
  fetchFn = globalThis.fetch,
}) {
  const validatedDevOrigin = normalizeLoopbackDevOrigin(workbenchDevOrigin);
  return async function handleProtocolRequest(request) {
    const parsed = new URL(request.url);
    const requestOrigin = `${parsed.protocol}//${parsed.host}`.toLowerCase();
    if (requestOrigin === DESKTOP_SHELL_ORIGIN) {
      return serveDirectoryAsset(request, shellDir);
    }
    if (requestOrigin !== DESKTOP_APP_ORIGIN) {
      return new Response('Forbidden origin', { status: 403 });
    }

    // ADR-0022 Confined Asset Route (`phytory-app://app/domain-packs/<packId>/*`)
    // Always fail closed here — never fall through to `forwardToLoopbackHost`.
    const rawPathname = extractRawUrlPathname(request.url) ?? parsed.pathname;
    if (isConfinedAssetRoutePathname(rawPathname) || isConfinedAssetRoutePathname(parsed.pathname)) {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return confinedErrorResponse(405, { allow: 'GET, HEAD' });
      }
      const originHeader = request.headers.get('origin');
      if (!isAllowedConfinedAssetOrigin(originHeader, DESKTOP_APP_ORIGIN)) {
        return confinedErrorResponse(403);
      }
      if (!originHeader && !isAllowedConfinedAssetReferer(request.headers.get('referer'), DESKTOP_APP_ORIGIN)) {
        return confinedErrorResponse(403);
      }

      const parsedRoute = parseConfinedAssetPathname(rawPathname);
      if (!parsedRoute.ok) {
        return confinedErrorResponse(parsedRoute.status);
      }

      if (typeof resolveConfinedAsset === 'function') {
        const resolved = await resolveConfinedAsset(rawPathname, {
          resolveWorkspaceRootById,
          headOnly: request.method === 'HEAD',
          parsedRoute,
        });
        if (!resolved || !resolved.ok) {
          return confinedErrorResponse(resolved?.status || 404);
        }
        const byteLength =
          typeof resolved.byteLength === 'number'
            ? resolved.byteLength
            : resolved.body?.byteLength;
        const headers = buildConfinedAssetResponseHeaders({
          mimeType: resolved.mimeType || parsedRoute.mimeType,
          kind: resolved.kind || parsedRoute.kind,
          byteLength,
        });
        return new Response(request.method === 'HEAD' ? null : resolved.body, {
          status: 200,
          headers,
        });
      }

      if (typeof resolveDomainPackAsset === 'function') {
        if (parsedRoute.kind !== 'panel') {
          return confinedErrorResponse(404);
        }
        const resolved = await resolveDomainPackAsset(parsedRoute.packId, parsedRoute.relPath);
        if (!resolved) {
          return confinedErrorResponse(404);
        }
        const headers = buildConfinedAssetResponseHeaders({
          mimeType: resolved.mimeType || parsedRoute.mimeType,
          kind: 'panel',
          byteLength: resolved.body?.byteLength,
        });
        return new Response(request.method === 'HEAD' ? null : resolved.body, {
          status: 200,
          headers,
        });
      }

      return confinedErrorResponse(404);
    }

    const session = getHostSession?.();
    if (session?.baseUrl && session?.cookie) {
      // Static web assets if separately packaged
      if (
        webRootDir &&
        (parsed.pathname === '/' || parsed.pathname === '/index.html' || parsed.pathname.startsWith('/assets/'))
      ) {
        const assetRes = await serveDirectoryAsset(request, webRootDir, {
          injectBootStub: true,
          hostBaseUrl: session.baseUrl,
          workbenchDevOrigin: validatedDevOrigin,
        });
        if (assetRes.status !== 404) return assetRes;
      }
      return forwardToLoopbackHost(request, session.baseUrl, session.cookie, {
        workbenchDevOrigin: validatedDevOrigin,
        fetchFn,
      });
    }

    return new Response('Host session is not ready', { status: 503 });
  };
}
