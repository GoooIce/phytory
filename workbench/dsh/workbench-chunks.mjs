import { readFile } from 'node:fs/promises';

const DEFAULT_WORKBENCH_3D_URL = new URL('../dist/workbench-3d.mjs', import.meta.url);

export function resolveMountPrefix(config) {
  return typeof config?.mountPrefix === 'string' && config.mountPrefix.startsWith('/') && config.mountPrefix.length > 1
    ? config.mountPrefix.replace(/\/+$/, '')
    : '/thoughtdag';
}

function isSameOrigin(req, originHeader) {
  let parsed;
  try {
    parsed = new URL(originHeader);
  } catch {
    return false;
  }
  const hostHeader = typeof req.headers?.host === 'string' ? req.headers.host : '';
  if (!hostHeader || parsed.host !== hostHeader) return false;
  const forwardedProto = typeof req.headers?.['x-forwarded-proto'] === 'string'
    ? `${req.headers['x-forwarded-proto'].split(',')[0].trim().toLowerCase()}:`
    : undefined;
  const protocol = forwardedProto === 'https:' || forwardedProto === 'http:'
    ? forwardedProto
    : (req.socket?.encrypted ? 'https:' : 'http:');
  return parsed.protocol === protocol && parsed.origin === originHeader;
}

/** Exact, read-only route for lazy-loaded workbench ESM chunks. Request paths
 * never become filesystem paths; only the fixed built chunk URL is read. */
export function createWorkbenchChunkHandler(options = {}) {
  const source = options.chunkUrl ?? DEFAULT_WORKBENCH_3D_URL;

  return async function handleWorkbenchChunk(req, res) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { allow: 'GET, HEAD', 'cache-control': 'no-store' });
      res.end();
      return;
    }

    const origin = req.headers?.origin;
    if (typeof origin === 'string' && origin.length > 0 && !isSameOrigin(req, origin)) {
      res.writeHead(403, { 'cache-control': 'no-store' });
      res.end();
      return;
    }

    try {
      const body = await readFile(source);
      res.writeHead(200, {
        'content-type': 'application/javascript; charset=utf-8',
        'content-length': body.length,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      });
      res.end(req.method === 'HEAD' ? undefined : body);
    } catch {
      res.writeHead(404, { 'cache-control': 'no-store' });
      res.end();
    }
  };
}

export function registerWorkbenchChunks(ctx, config) {
  const prefix = resolveMountPrefix(config);
  const handler = createWorkbenchChunkHandler();
  ctx.effect(
    () => ctx.webServer.register({ kind: 'exact', path: `${prefix}/workbench-3d.mjs`, handler }),
    'phytory: workbench-3d.mjs',
  );
}
