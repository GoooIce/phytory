import { readFile } from 'node:fs/promises';
import identity from '../brand.json' with { type: 'json' };

/** Exact, read-only routes for the three owned brand images. Request paths
 * never become filesystem paths; there is no directory/static-tree handler. */
export function registerBrandAssets(ctx, config) {
  const prefix = typeof config?.mountPrefix === 'string' && config.mountPrefix.startsWith('/') && config.mountPrefix.length > 1
    ? config.mountPrefix.replace(/\/+$/, '') : '/thoughtdag';
  for (const filename of Object.values(identity.assets)) {
    const source = new URL(`../assets/brand/${filename}`, import.meta.url);
    const handler = async (req, res) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { allow: 'GET, HEAD' });
        res.end();
        return;
      }
      try {
        const body = await readFile(source);
        res.writeHead(200, {
          'content-type': 'image/png',
          'content-length': body.length,
          'cache-control': 'private, max-age=3600',
          'x-content-type-options': 'nosniff',
        });
        res.end(req.method === 'HEAD' ? undefined : body);
      } catch {
        res.writeHead(404, { 'cache-control': 'no-store' });
        res.end();
      }
    };
    ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: `${prefix}/brand/${filename}`, handler }), `phytory: ${filename}`);
  }
}
