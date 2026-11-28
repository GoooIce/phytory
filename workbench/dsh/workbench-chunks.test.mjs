import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { createWorkbenchChunkHandler, registerWorkbenchChunks, resolveMountPrefix } from './workbench-chunks.mjs';

function mockRes() {
  let statusCode = 0;
  let headers = {};
  let body = Buffer.alloc(0);
  return {
    writeHead(status, hdrs = {}) {
      statusCode = status;
      headers = Object.fromEntries(Object.entries(hdrs).map(([k, v]) => [k.toLowerCase(), v]));
    },
    end(chunk) {
      if (chunk !== undefined) {
        body = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      }
    },
    snapshot() {
      return { status: statusCode, headers, body: body.toString('utf8') };
    },
  };
}

test('createWorkbenchChunkHandler serves built chunk for GET, HEAD, Origin-less, and same-origin requests', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'wb-chunks-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const chunkFile = join(dir, 'workbench-3d.mjs');
  await writeFile(chunkFile, 'export function mountModel3dViewer() {}\n', 'utf8');
  const handler = createWorkbenchChunkHandler({ chunkUrl: pathToFileURL(chunkFile) });

  const resGet = mockRes();
  await handler({ method: 'GET', headers: { host: '127.0.0.1:3082' }, socket: {} }, resGet);
  assert.equal(resGet.snapshot().status, 200);
  assert.equal(resGet.snapshot().headers['content-type'], 'application/javascript; charset=utf-8');
  assert.equal(resGet.snapshot().headers['cache-control'], 'no-store');
  assert.equal(resGet.snapshot().headers['x-content-type-options'], 'nosniff');
  assert.match(resGet.snapshot().body, /mountModel3dViewer/);

  const resHead = mockRes();
  await handler({ method: 'HEAD', headers: { host: '127.0.0.1:3082' }, socket: {} }, resHead);
  assert.equal(resHead.snapshot().status, 200);
  assert.equal(resHead.snapshot().body, '');
  assert.ok(Number(resHead.snapshot().headers['content-length']) > 0);

  const resSameOrigin = mockRes();
  await handler({
    method: 'GET',
    headers: { host: 'dev.local:3082', origin: 'http://dev.local:3082' },
    socket: {},
  }, resSameOrigin);
  assert.equal(resSameOrigin.snapshot().status, 200);
});

test('createWorkbenchChunkHandler rejects non-GET/HEAD (405), cross-origin (403), and missing file (404)', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'wb-chunks-missing-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const existingFile = join(dir, 'workbench-3d.mjs');
  await writeFile(existingFile, 'export const ok = true;\n', 'utf8');
  const handler = createWorkbenchChunkHandler({ chunkUrl: pathToFileURL(existingFile) });

  const resPost = mockRes();
  await handler({ method: 'POST', headers: { host: '127.0.0.1:3082' }, socket: {} }, resPost);
  assert.equal(resPost.snapshot().status, 405);
  assert.equal(resPost.snapshot().headers.allow, 'GET, HEAD');

  const resCrossOrigin = mockRes();
  await handler({
    method: 'GET',
    headers: { host: '127.0.0.1:3082', origin: 'http://evil.example:3082' },
    socket: {},
  }, resCrossOrigin);
  assert.equal(resCrossOrigin.snapshot().status, 403);

  const resProtoMismatch = mockRes();
  await handler({
    method: 'GET',
    headers: { host: '127.0.0.1:3082', origin: 'https://127.0.0.1:3082' },
    socket: { encrypted: false },
  }, resProtoMismatch);
  assert.equal(resProtoMismatch.snapshot().status, 403);

  const missingHandler = createWorkbenchChunkHandler({ chunkUrl: pathToFileURL(join(dir, 'does-not-exist.mjs')) });
  const resMissing = mockRes();
  await missingHandler({ method: 'GET', headers: { host: '127.0.0.1:3082' }, socket: {} }, resMissing);
  assert.equal(resMissing.snapshot().status, 404);
});

test('registerWorkbenchChunks registers exact /<prefix>/workbench-3d.mjs route', () => {
  const routes = [];
  const ctx = {
    effect(fn) { fn(); },
    webServer: {
      register(route) { routes.push(route); },
    },
  };
  registerWorkbenchChunks(ctx, { mountPrefix: '/custom/' });
  assert.equal(resolveMountPrefix(undefined), '/thoughtdag');
  assert.equal(routes.length, 1);
  assert.equal(routes[0].kind, 'exact');
  assert.equal(routes[0].path, '/custom/workbench-3d.mjs');
  assert.equal(typeof routes[0].handler, 'function');
});
