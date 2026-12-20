import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  CONFINED_ARTIFACT_OFFLINE_CSP,
} from '../src/confined-asset-contract.mjs';
import {
  CONFINED_ASSET_ROUTE_CONTRACT_VERSION,
  buildConfinedAssetErrorResponse,
  createConfinedAssetResolver,
  hasConfinedAssetRouteCapability,
} from '../src/confined-asset-resolver.mjs';

function parseErrorJson(result) {
  assert.ok(Buffer.isBuffer(result.body), 'non-HEAD error must carry a Buffer JSON body');
  return JSON.parse(result.body.toString('utf8'));
}

test('contract version and runtime capability probe validate exported module contracts without string matching', () => {
  assert.equal(CONFINED_ASSET_ROUTE_CONTRACT_VERSION, '3.0.0');

  assert.equal(
    hasConfinedAssetRouteCapability({ CONFINED_ASSET_ROUTE_CONTRACT_VERSION }),
    true,
  );
  assert.equal(hasConfinedAssetRouteCapability(null), false);
  assert.equal(hasConfinedAssetRouteCapability({}), false);
  assert.equal(
    hasConfinedAssetRouteCapability({ CONFINED_ASSET_ROUTE_CONTRACT_VERSION: '0.0.0' }),
    false,
  );
  assert.equal(
    hasConfinedAssetRouteCapability({ confinedAssetHandler: () => {} }),
    false,
  );
});

test('buildConfinedAssetErrorResponse emits uniform error envelopes for non-HEAD and HEAD', () => {
  const getErr = buildConfinedAssetErrorResponse({
    status: 405,
    reason: 'method_not_allowed',
    extraHeaders: { Allow: 'GET, HEAD' },
  });
  assert.equal(getErr.ok, false);
  assert.equal(getErr.status, 405);
  assert.equal(getErr.reason, 'method_not_allowed');
  assert.equal(getErr.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(getErr.headers['cache-control'], 'no-store');
  assert.equal(getErr.headers['x-content-type-options'], 'nosniff');
  assert.equal(getErr.headers.allow, 'GET, HEAD');
  assert.deepEqual(parseErrorJson(getErr), { error: 'method_not_allowed' });
  assert.equal(getErr.byteLength, getErr.body.length);

  const headErr = buildConfinedAssetErrorResponse({
    status: 403,
    reason: 'untrusted_origin',
    headOnly: true,
  });
  assert.equal(headErr.ok, false);
  assert.equal(headErr.status, 403);
  assert.equal(headErr.body, null);
  assert.equal(headErr.byteLength, 0);
  assert.equal(headErr.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(headErr.headers['cache-control'], 'no-store');
  assert.equal(headErr.headers['x-content-type-options'], 'nosniff');
});

test('createConfinedAssetResolver serves workspace-artifact, workspace-media, and workspace-scene over GET and HEAD via lookupWorkspaceRoot seam', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'confined-resolver-ok-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const workspaceDir = join(root, 'ws-case-01');
  await Promise.all([
    mkdir(join(workspaceDir, '.phytory', 'artifacts', 'micro-app-1', 'models'), { recursive: true }),
    mkdir(join(workspaceDir, 'media'), { recursive: true }),
    mkdir(join(workspaceDir, '.phytory', 'scenes'), { recursive: true }),
  ]);

  const panelHtml = Buffer.from('<!doctype html><h1>micro-app</h1>', 'utf8');
  const glbBytes = Buffer.from([0x67, 0x6c, 0x54, 0x46, 0x02, 0x00, 0x00, 0x00]);
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const sceneBytes = Buffer.from(JSON.stringify({ sceneId: 's1', zoom: 1.5 }), 'utf8');

  await writeFile(join(workspaceDir, '.phytory', 'artifacts', 'micro-app-1', 'index.html'), panelHtml);
  await writeFile(join(workspaceDir, '.phytory', 'artifacts', 'micro-app-1', 'models', 'mesh.glb'), glbBytes);
  await writeFile(join(workspaceDir, 'media', 'slice.png'), pngBytes);
  await writeFile(join(workspaceDir, '.phytory', 'scenes', 'view-1.json'), sceneBytes);

  const resolver = createConfinedAssetResolver({
    lookupWorkspaceRoot: async (workspaceId) => (workspaceId === 'ws-case-01' ? workspaceDir : null),
  });

  // Workspace artifact GET with opaque Origin: null
  const artifactGet = await resolver.resolve({
    method: 'GET',
    rawUrl: 'phytory-app://app/workspace-assets/ws-case-01/.phytory/artifacts/micro-app-1/',
    origin: 'null',
    expectedSameOrigin: 'phytory-app://app',
  });
  assert.equal(artifactGet.ok, true);
  assert.equal(artifactGet.status, 200);
  assert.equal(artifactGet.kind, 'workspace-artifact');
  assert.equal(artifactGet.headers['content-type'], 'text/html; charset=utf-8');
  assert.equal(artifactGet.headers['access-control-allow-origin'], '*');
  assert.equal(artifactGet.headers['cross-origin-resource-policy'], 'cross-origin');
  assert.equal(artifactGet.headers['x-content-type-options'], 'nosniff');
  assert.equal(artifactGet.headers['cache-control'], 'no-store');
  assert.equal(artifactGet.headers['content-length'], String(panelHtml.length));
  assert.equal(artifactGet.headers['content-security-policy'], CONFINED_ARTIFACT_OFFLINE_CSP);
  assert.deepEqual(artifactGet.body, panelHtml);

  // Built-in offline runtime bridge script GET & HEAD work without disk workspace lookup
  const bridgeGet = await resolver.resolve({
    method: 'GET',
    rawUrl: '/workspace-assets/__runtime__/phytory-artifact-bridge.js',
    origin: 'null',
    expectedSameOrigin: 'phytory-app://app',
  });
  assert.equal(bridgeGet.ok, true);
  assert.equal(bridgeGet.status, 200);
  assert.equal(bridgeGet.kind, 'runtime-asset');
  assert.equal(bridgeGet.headers['content-type'], 'text/javascript; charset=utf-8');
  assert.match(bridgeGet.body.toString('utf8'), /PhytoryArtifactBridge/);

  const offlineVizGet = await resolver.resolve({
    method: 'GET',
    rawUrl: '/workspace-assets/__runtime__/phytory-offline-viz.js',
    origin: 'null',
    expectedSameOrigin: 'http://[::1]:3080',
  });
  assert.equal(offlineVizGet.ok, true);
  assert.equal(offlineVizGet.status, 200);
  assert.equal(offlineVizGet.kind, 'runtime-asset');
  assert.match(offlineVizGet.body.toString('utf8'), /PhytoryOfflineViz/);

  const ipv6ArtifactGet = await resolver.resolve({
    method: 'GET',
    rawUrl: 'http://[::1]:3080/workspace-assets/ws-case-01/.phytory/artifacts/micro-app-1/index.html',
    origin: 'null',
    expectedSameOrigin: 'http://[::1]:3080',
  });
  assert.equal(ipv6ArtifactGet.ok, true);
  assert.match(
    ipv6ArtifactGet.headers['content-security-policy'],
    /script-src http:\/\/\[::1\]:3080\/workspace-assets\/ phytory-app:\/\/app\/workspace-assets\//,
  );
  assert.match(ipv6ArtifactGet.headers['content-security-policy'], /connect-src 'none'/);

  const bridgeHead = await resolver.resolve({
    method: 'HEAD',
    rawUrl: '/workspace-assets/__runtime__/phytory-artifact-bridge.js',
    origin: 'null',
    expectedSameOrigin: 'http://127.0.0.1:3080',
  });
  assert.equal(bridgeHead.ok, true);
  assert.equal(bridgeHead.status, 200);
  assert.equal(bridgeHead.body, null);

  // Workspace artifact HEAD returns content-length and null body
  const artifactHead = await resolver.resolve({
    method: 'HEAD',
    rawUrl: '/workspace-assets/ws-case-01/.phytory/artifacts/micro-app-1/models/mesh.glb?v=1',
    origin: 'http://127.0.0.1:3080',
    expectedSameOrigin: 'http://127.0.0.1:3080',
  });
  assert.equal(artifactHead.ok, true);
  assert.equal(artifactHead.status, 200);
  assert.equal(artifactHead.headers['content-type'], 'model/gltf-binary');
  assert.equal(artifactHead.headers['content-length'], String(glbBytes.length));
  assert.equal(artifactHead.body, null);

  // Workspace media GET carries sandbox CSP
  const wsMedia = await resolver.resolve({
    method: 'GET',
    rawUrl: '/workspace-assets/ws-case-01/media/slice.png',
    origin: 'null',
    expectedSameOrigin: 'phytory-app://app',
  });
  assert.equal(wsMedia.ok, true);
  assert.equal(wsMedia.status, 200);
  assert.equal(wsMedia.kind, 'workspace-media');
  assert.equal(wsMedia.headers['content-type'], 'image/png');
  assert.equal(wsMedia.headers['content-security-policy'], "default-src 'none'; sandbox");
  assert.deepEqual(wsMedia.body, pngBytes);

  // Workspace scene JSON GET carries sandbox CSP
  const wsScene = await resolver.resolve({
    method: 'GET',
    rawUrl: '/workspace-assets/ws-case-01/.phytory/scenes/view-1.json',
    origin: 'null',
    expectedSameOrigin: 'phytory-app://app',
  });
  assert.equal(wsScene.ok, true);
  assert.equal(wsScene.status, 200);
  assert.equal(wsScene.kind, 'workspace-scene');
  assert.equal(wsScene.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(wsScene.headers['content-security-policy'], "default-src 'none'; sandbox");
  assert.deepEqual(wsScene.body, sceneBytes);
});

test('createConfinedAssetResolver enforces method, origin/referer, ledger blocking, symlink-escape, and size fencing (never safe_mode_active)', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'confined-resolver-guard-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const workspaceDir = join(root, 'ws');
  const outsideDir = join(root, 'outside');
  await Promise.all([
    mkdir(join(workspaceDir, '.phytory', 'artifacts', 'app-1'), { recursive: true }),
    mkdir(join(workspaceDir, 'media'), { recursive: true }),
    mkdir(join(workspaceDir, '.phytory', 'scenes'), { recursive: true }),
    mkdir(outsideDir, { recursive: true }),
  ]);

  const secretFile = join(outsideDir, 'secret.glb');
  await writeFile(secretFile, Buffer.from('SECRET'));
  await writeFile(join(workspaceDir, '.phytory', 'artifacts', 'app-1', 'index.html'), '<h1>ok</h1>');
  await writeFile(join(workspaceDir, '.phytory', 'scenes', 'big.json'), Buffer.alloc(4 * 1024 * 1024 + 32, 0x20));
  await symlink(secretFile, join(workspaceDir, '.phytory', 'artifacts', 'app-1', 'escape.glb'));
  await symlink(secretFile, join(workspaceDir, 'media', 'escape.glb'));

  const resolver = createConfinedAssetResolver({
    lookupWorkspaceRoot: (wsId) => (wsId === 'ws-1' ? workspaceDir : null),
  });

  // 1. Method fencing -> 405 + allow: GET, HEAD + JSON error body
  for (const method of ['POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS']) {
    const res = await resolver.resolve({
      method,
      rawUrl: '/workspace-assets/ws-1/.phytory/artifacts/app-1/index.html',
      expectedSameOrigin: 'phytory-app://app',
    });
    assert.equal(res.ok, false);
    assert.equal(res.status, 405);
    assert.equal(res.headers.allow, 'GET, HEAD');
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    assert.equal(res.headers['content-type'], 'application/json; charset=utf-8');
    assert.equal(typeof parseErrorJson(res).error, 'string');
  }

  // 2. Origin & Referer fencing -> 403 (GET JSON body, HEAD null body)
  const badOriginGet = await resolver.resolve({
    method: 'GET',
    rawUrl: '/workspace-assets/ws-1/.phytory/artifacts/app-1/index.html',
    origin: 'https://evil.example',
    expectedSameOrigin: 'phytory-app://app',
  });
  assert.equal(badOriginGet.status, 403);
  assert.equal(parseErrorJson(badOriginGet).error, 'untrusted_origin');

  const badOriginHead = await resolver.resolve({
    method: 'HEAD',
    rawUrl: '/workspace-assets/ws-1/.phytory/artifacts/app-1/index.html',
    origin: 'https://evil.example',
    expectedSameOrigin: 'phytory-app://app',
  });
  assert.equal(badOriginHead.status, 403);
  assert.equal(badOriginHead.body, null);

  const badReferer = await resolver.resolve({
    method: 'GET',
    rawUrl: '/workspace-assets/ws-1/.phytory/artifacts/app-1/index.html',
    referer: 'https://evil.example/page',
    expectedSameOrigin: 'http://127.0.0.1:3080',
  });
  assert.equal(badReferer.status, 403);
  assert.equal(parseErrorJson(badReferer).error, 'untrusted_referer');

  // 3. Malformed URL / route errors / retired /domain-packs/ route -> 400 / 403 / 404
  const badUrl = await resolver.resolve({ method: 'GET', rawUrl: 'not-a-path' });
  assert.equal(badUrl.status, 400);
  assert.equal(parseErrorJson(badUrl).error, 'invalid_request_url');

  const retiredRoute = await resolver.resolve({ method: 'GET', rawUrl: '/domain-packs/retired/index.html' });
  assert.equal(retiredRoute.status, 404);

  const traversal = await resolver.resolve({
    method: 'GET',
    rawUrl: '/workspace-assets/ws-1/%2e%2e/secret.json',
  });
  assert.equal(traversal.status, 403);

  // 4. Safe mode is retired: routes remain accessible even if callers pass legacy safeMode/isSafeMode options
  const legacySafeResolver = createConfinedAssetResolver({
    safeMode: true,
    isSafeMode: () => true,
    lookupWorkspaceRoot: (wsId) => (wsId === 'ws-1' ? workspaceDir : null),
  });
  const legacySafeGet = await legacySafeResolver.resolve({
    method: 'GET',
    rawUrl: '/workspace-assets/ws-1/.phytory/artifacts/app-1/index.html',
  });
  assert.equal(legacySafeGet.status, 200);
  const legacySafeHead = await legacySafeResolver.resolve({
    method: 'HEAD',
    rawUrl: '/workspace-assets/ws-1/.phytory/artifacts/app-1/index.html',
  });
  assert.equal(legacySafeHead.status, 200);
  assert.equal(legacySafeHead.body, null);

  // 5. Missing workspace -> 404
  assert.equal((await resolver.resolve({ method: 'GET', rawUrl: '/workspace-assets/unknown-ws/media/x.png' })).status, 404);

  // 6. Symlink escape in workspace-artifact and workspace-media -> 403
  for (const symPath of [
    '/workspace-assets/ws-1/.phytory/artifacts/app-1/escape.glb',
    '/workspace-assets/ws-1/media/escape.glb',
  ]) {
    const res = await resolver.resolve({ method: 'GET', rawUrl: symPath });
    assert.equal(res.status, 403, `Expected 403 on symlink ${symPath}`);
  }

  // 7. Oversized scene JSON -> 413 on GET (JSON error) and HEAD (null body)
  const bigGet = await resolver.resolve({
    method: 'GET',
    rawUrl: '/workspace-assets/ws-1/.phytory/scenes/big.json',
  });
  assert.equal(bigGet.status, 413);
  assert.equal(parseErrorJson(bigGet).error, 'payload_too_large');

  const bigHead = await resolver.resolve({
    method: 'HEAD',
    rawUrl: '/workspace-assets/ws-1/.phytory/scenes/big.json',
  });
  assert.equal(bigHead.status, 413);
  assert.equal(bigHead.body, null);

  // 8. Workspace route without workspace lookup adapter -> 403
  const noWsResolver = createConfinedAssetResolver({});
  const noWsRes = await noWsResolver.resolve({
    method: 'GET',
    rawUrl: '/workspace-assets/ws-1/.phytory/scenes/big.json',
  });
  assert.equal(noWsRes.status, 403);
  assert.equal(parseErrorJson(noWsRes).error, 'workspace_resolver_unavailable');

  // 9. Throwing lookupWorkspaceRoot adapter fails closed with 500 without leaking stack
  const throwingResolver = createConfinedAssetResolver({
    lookupWorkspaceRoot: () => {
      throw new Error('/secret/internal/path boom');
    },
  });
  const errRes = await throwingResolver.resolve({
    method: 'GET',
    rawUrl: '/workspace-assets/ws-1/.phytory/artifacts/app-1/index.html',
  });
  assert.equal(errRes.status, 500);
  assert.equal(parseErrorJson(errRes).error, 'confined_asset_unavailable');

  // 10. Malformed resolve() invocation fails closed cleanly
  const malformedRes = await resolver.resolve(null);
  assert.equal(malformedRes.ok, false);
  assert.equal(malformedRes.status, 405);
});
