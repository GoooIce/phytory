import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  CONFINED_ASSET_DISABLED_PACK_STATUSES,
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
  assert.equal(typeof CONFINED_ASSET_ROUTE_CONTRACT_VERSION, 'string');
  assert.ok(CONFINED_ASSET_ROUTE_CONTRACT_VERSION.length > 0);
  assert.deepEqual(
    [...CONFINED_ASSET_DISABLED_PACK_STATUSES],
    [
      'disabled',
      'incompatible_disabled',
      'conflict_disabled',
      'corrupt_disabled',
      'safe_mode_disabled',
    ],
  );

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

test('buildConfinedAssetErrorResponse emits uniform Q9 error envelopes for non-HEAD and HEAD', () => {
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
    reason: 'pack_disabled',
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

test('createConfinedAssetResolver serves panel, dataset, workspace-media, and workspace-scene over GET and HEAD via lookup adapter seam', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'confined-resolver-ok-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const versionDir = join(root, 'pack-v1');
  const datasetDir = join(root, 'dataset-atlas');
  const workspaceDir = join(root, 'ws-case-01');
  await Promise.all([
    mkdir(join(versionDir, 'panel', 'models'), { recursive: true }),
    mkdir(join(datasetDir, 'meshes'), { recursive: true }),
    mkdir(join(workspaceDir, 'media'), { recursive: true }),
    mkdir(join(workspaceDir, '.phytory', 'scenes'), { recursive: true }),
  ]);

  const panelHtml = Buffer.from('<!doctype html><h1>isolated-panel</h1>', 'utf8');
  const glbBytes = Buffer.from([0x67, 0x6c, 0x54, 0x46, 0x02, 0x00, 0x00, 0x00]);
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const sceneBytes = Buffer.from(JSON.stringify({ sceneId: 's1', zoom: 1.5 }), 'utf8');

  await writeFile(join(versionDir, 'panel', 'index.html'), panelHtml);
  await writeFile(join(versionDir, 'panel', 'models', 'mesh.glb'), glbBytes);
  await writeFile(join(datasetDir, 'meshes', 'part.glb'), glbBytes);
  await writeFile(join(workspaceDir, 'media', 'slice.png'), pngBytes);
  await writeFile(join(workspaceDir, '.phytory', 'scenes', 'view-1.json'), sceneBytes);

  const resolver = createConfinedAssetResolver({
    lookupPack: async (packId) => {
      if (packId !== 'viewer-pack') return null;
      return {
        status: 'ready',
        versionDir,
        declaredDatasetSlots: new Set(['atlas']),
        datasetBindings: {
          atlas: { path: datasetDir },
          undeclared: { path: datasetDir },
        },
      };
    },
    lookupWorkspaceRoot: async (workspaceId) => (workspaceId === 'ws-case-01' ? workspaceDir : null),
  });

  // Panel GET with opaque Origin: null
  const panelGet = await resolver.resolve({
    method: 'GET',
    rawUrl: 'phytory-app://app/domain-packs/viewer-pack/',
    origin: 'null',
    expectedSameOrigin: 'phytory-app://app',
  });
  assert.equal(panelGet.ok, true);
  assert.equal(panelGet.status, 200);
  assert.equal(panelGet.kind, 'panel');
  assert.equal(panelGet.headers['content-type'], 'text/html; charset=utf-8');
  assert.equal(panelGet.headers['access-control-allow-origin'], '*');
  assert.equal(panelGet.headers['cross-origin-resource-policy'], 'cross-origin');
  assert.equal(panelGet.headers['x-content-type-options'], 'nosniff');
  assert.equal(panelGet.headers['cache-control'], 'no-store');
  assert.equal(panelGet.headers['content-length'], String(panelHtml.length));
  assert.equal(Object.hasOwn(panelGet.headers, 'content-security-policy'), false);
  assert.deepEqual(panelGet.body, panelHtml);

  // Panel HEAD returns content-length and null body
  const panelHead = await resolver.resolve({
    method: 'HEAD',
    rawUrl: '/domain-packs/viewer-pack/models/mesh.glb?v=1',
    origin: 'http://127.0.0.1:3080',
    expectedSameOrigin: 'http://127.0.0.1:3080',
  });
  assert.equal(panelHead.ok, true);
  assert.equal(panelHead.status, 200);
  assert.equal(panelHead.headers['content-type'], 'model/gltf-binary');
  assert.equal(panelHead.headers['content-length'], String(glbBytes.length));
  assert.equal(panelHead.body, null);

  // Dataset slot GET carries sandbox CSP
  const datasetGet = await resolver.resolve({
    method: 'GET',
    rawUrl: '/domain-packs/viewer-pack/datasets/atlas/meshes/part.glb',
    origin: 'null',
    expectedSameOrigin: 'http://127.0.0.1:3080',
  });
  assert.equal(datasetGet.ok, true);
  assert.equal(datasetGet.status, 200);
  assert.equal(datasetGet.kind, 'dataset');
  assert.equal(datasetGet.headers['content-security-policy'], "default-src 'none'; sandbox");
  assert.deepEqual(datasetGet.body, glbBytes);

  // Workspace media GET carries sandbox CSP
  const wsMedia = await resolver.resolve({
    method: 'GET',
    rawUrl: '/domain-packs/viewer-pack/workspace/ws-case-01/media/slice.png',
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
    rawUrl: '/domain-packs/viewer-pack/workspace/ws-case-01/.phytory/scenes/view-1.json',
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

test('createConfinedAssetResolver enforces method, origin/referer, safe-mode, disabled-status, slot allowlist, symlink, and size fencing', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'confined-resolver-guard-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const versionDir = join(root, 'pack-v1');
  const datasetDir = join(root, 'dataset');
  const workspaceDir = join(root, 'ws');
  const outsideDir = join(root, 'outside');
  await Promise.all([
    mkdir(join(versionDir, 'panel'), { recursive: true }),
    mkdir(join(datasetDir, 'meshes'), { recursive: true }),
    mkdir(join(workspaceDir, 'media'), { recursive: true }),
    mkdir(join(workspaceDir, '.phytory', 'scenes'), { recursive: true }),
    mkdir(outsideDir, { recursive: true }),
  ]);

  const secretFile = join(outsideDir, 'secret.glb');
  await writeFile(secretFile, Buffer.from('SECRET'));
  await writeFile(join(versionDir, 'panel', 'index.html'), '<h1>ok</h1>');
  await writeFile(join(datasetDir, 'meshes', 'ok.glb'), Buffer.from([1, 2, 3, 4]));
  await writeFile(join(workspaceDir, '.phytory', 'scenes', 'big.json'), Buffer.alloc(4 * 1024 * 1024 + 32, 0x20));
  await symlink(secretFile, join(versionDir, 'panel', 'escape.glb'));
  await symlink(secretFile, join(datasetDir, 'meshes', 'escape.glb'));
  await symlink(secretFile, join(workspaceDir, 'media', 'escape.glb'));

  let safeMode = false;
  const packs = new Map([
    [
      'active-pack',
      {
        status: 'ready',
        versionDir,
        declaredDatasetSlots: ['atlas'],
        datasetBindings: {
          atlas: { path: datasetDir },
          undeclared: { path: datasetDir },
        },
      },
    ],
    [
      'no-slots-pack',
      {
        status: 'ready',
        versionDir,
        declaredDatasetSlots: [],
        datasetBindings: { atlas: { path: datasetDir } },
      },
    ],
    [
      'omitted-slots-pack',
      {
        status: 'ready',
        versionDir,
        datasetBindings: { atlas: { path: datasetDir } },
      },
    ],
    [
      'disabled-flag-pack',
      {
        disabled: true,
        versionDir,
      },
    ],
    [
      'enabled-false-pack',
      {
        enabled: false,
        versionDir,
      },
    ],
    [
      'incompat-pack',
      {
        status: 'incompatible_disabled',
        versionDir,
      },
    ],
    [
      'conflict-pack',
      {
        status: 'conflict_disabled',
        versionDir,
      },
    ],
    [
      'corrupt-pack',
      {
        status: 'corrupt_disabled',
        versionDir,
      },
    ],
    [
      'safe-status-pack',
      {
        status: 'safe_mode_disabled',
        versionDir,
      },
    ],
    [
      'no-panel-dir-pack',
      {
        status: 'ready',
        versionDir: null,
        declaredDatasetSlots: ['atlas'],
        datasetBindings: { atlas: { path: datasetDir } },
      },
    ],
  ]);

  const resolver = createConfinedAssetResolver({
    isSafeMode: () => safeMode,
    lookupPack: (packId) => packs.get(packId) ?? null,
    lookupWorkspaceRoot: (wsId) => (wsId === 'ws-1' ? workspaceDir : null),
  });

  // 1. Method fencing -> 405 + allow: GET, HEAD + JSON error body
  for (const method of ['POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS']) {
    const res = await resolver.resolve({
      method,
      rawUrl: '/domain-packs/active-pack/index.html',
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
    rawUrl: '/domain-packs/active-pack/index.html',
    origin: 'https://evil.example',
    expectedSameOrigin: 'phytory-app://app',
  });
  assert.equal(badOriginGet.status, 403);
  assert.equal(parseErrorJson(badOriginGet).error, 'untrusted_origin');

  const badOriginHead = await resolver.resolve({
    method: 'HEAD',
    rawUrl: '/domain-packs/active-pack/index.html',
    origin: 'https://evil.example',
    expectedSameOrigin: 'phytory-app://app',
  });
  assert.equal(badOriginHead.status, 403);
  assert.equal(badOriginHead.body, null);
  assert.equal(badOriginHead.headers['cache-control'], 'no-store');
  assert.equal(badOriginHead.headers['x-content-type-options'], 'nosniff');

  const badReferer = await resolver.resolve({
    method: 'GET',
    rawUrl: '/domain-packs/active-pack/index.html',
    referer: 'https://evil.example/page',
    expectedSameOrigin: 'http://127.0.0.1:3080',
  });
  assert.equal(badReferer.status, 403);
  assert.equal(parseErrorJson(badReferer).error, 'untrusted_referer');

  // 3. Malformed URL / route errors -> 400 / 403 / 404
  const badUrl = await resolver.resolve({ method: 'GET', rawUrl: 'not-a-path' });
  assert.equal(badUrl.status, 400);
  assert.equal(parseErrorJson(badUrl).error, 'invalid_request_url');

  const badPackId = await resolver.resolve({ method: 'GET', rawUrl: '/domain-packs/BAD_ID/index.html' });
  assert.equal(badPackId.status, 400);

  const traversal = await resolver.resolve({
    method: 'GET',
    rawUrl: '/domain-packs/active-pack/%2e%2e/manifest.json',
  });
  assert.equal(traversal.status, 403);

  // 4. Disabled pack variants all fail closed with 403 on GET and empty-body 403 on HEAD
  for (const packId of [
    'disabled-flag-pack',
    'enabled-false-pack',
    'incompat-pack',
    'conflict-pack',
    'corrupt-pack',
    'safe-status-pack',
  ]) {
    const getRes = await resolver.resolve({
      method: 'GET',
      rawUrl: `/domain-packs/${packId}/index.html`,
    });
    assert.equal(getRes.status, 403, `Expected 403 for ${packId}`);
    assert.equal(getRes.headers['cache-control'], 'no-store');
    assert.equal(getRes.headers['x-content-type-options'], 'nosniff');
    assert.equal(getRes.headers['content-type'], 'application/json; charset=utf-8');
    assert.ok(parseErrorJson(getRes).error.length > 0);

    const headRes = await resolver.resolve({
      method: 'HEAD',
      rawUrl: `/domain-packs/${packId}/index.html`,
    });
    assert.equal(headRes.status, 403, `Expected 403 on HEAD for ${packId}`);
    assert.equal(headRes.body, null);
  }

  // 5. Safe mode globally gates active and unknown packs with 403
  safeMode = true;
  const safeGet = await resolver.resolve({
    method: 'GET',
    rawUrl: '/domain-packs/active-pack/index.html',
  });
  assert.equal(safeGet.status, 403);
  assert.equal(parseErrorJson(safeGet).error, 'safe_mode_active');
  const safeHead = await resolver.resolve({
    method: 'HEAD',
    rawUrl: '/domain-packs/active-pack/index.html',
  });
  assert.equal(safeHead.status, 403);
  assert.equal(safeHead.body, null);
  safeMode = false;

  // 6. Fail-closed dataset slot allowlist & missing/unverified bindings
  for (const path of [
    '/domain-packs/active-pack/datasets/undeclared/meshes/ok.glb',
    '/domain-packs/active-pack/datasets/missing-binding/meshes/ok.glb',
    '/domain-packs/no-slots-pack/datasets/atlas/meshes/ok.glb',
    '/domain-packs/omitted-slots-pack/datasets/atlas/meshes/ok.glb',
  ]) {
    const res = await resolver.resolve({ method: 'GET', rawUrl: path });
    assert.equal(res.status, 403, `Expected 403 for ${path}`);
  }

  // 7. Missing pack / missing panel dir / missing workspace -> 404
  assert.equal((await resolver.resolve({ method: 'GET', rawUrl: '/domain-packs/unknown/index.html' })).status, 404);
  assert.equal((await resolver.resolve({ method: 'GET', rawUrl: '/domain-packs/no-panel-dir-pack/index.html' })).status, 404);
  assert.equal((await resolver.resolve({ method: 'GET', rawUrl: '/domain-packs/active-pack/workspace/unknown-ws/media/x.png' })).status, 404);

  // 8. Symlink escape in panel, dataset, and workspace -> 403
  for (const symPath of [
    '/domain-packs/active-pack/escape.glb',
    '/domain-packs/active-pack/datasets/atlas/meshes/escape.glb',
    '/domain-packs/active-pack/workspace/ws-1/media/escape.glb',
  ]) {
    const res = await resolver.resolve({ method: 'GET', rawUrl: symPath });
    assert.equal(res.status, 403, `Expected 403 on symlink ${symPath}`);
  }

  // 9. Oversized scene JSON -> 413 on GET (JSON error) and HEAD (null body)
  const bigGet = await resolver.resolve({
    method: 'GET',
    rawUrl: '/domain-packs/active-pack/workspace/ws-1/.phytory/scenes/big.json',
  });
  assert.equal(bigGet.status, 413);
  assert.equal(parseErrorJson(bigGet).error, 'payload_too_large');

  const bigHead = await resolver.resolve({
    method: 'HEAD',
    rawUrl: '/domain-packs/active-pack/workspace/ws-1/.phytory/scenes/big.json',
  });
  assert.equal(bigHead.status, 413);
  assert.equal(bigHead.body, null);

  // 10. Workspace route without workspace lookup adapter -> 403
  const noWsResolver = createConfinedAssetResolver({
    lookupPack: (packId) => packs.get(packId) ?? null,
  });
  const noWsRes = await noWsResolver.resolve({
    method: 'GET',
    rawUrl: '/domain-packs/active-pack/workspace/ws-1/.phytory/scenes/big.json',
  });
  assert.equal(noWsRes.status, 403);
  assert.equal(parseErrorJson(noWsRes).error, 'workspace_resolver_unavailable');

  // 11. Throwing lookupPack adapter fails closed with 500 without leaking stack
  const throwingResolver = createConfinedAssetResolver({
    lookupPack: () => {
      throw new Error('/secret/internal/path boom');
    },
  });
  const errRes = await throwingResolver.resolve({
    method: 'GET',
    rawUrl: '/domain-packs/active-pack/index.html',
  });
  assert.equal(errRes.status, 500);
  assert.equal(parseErrorJson(errRes).error, 'confined_asset_unavailable');

  // 12. Malformed resolve() invocation fails closed cleanly
  const malformedRes = await resolver.resolve(null);
  assert.equal(malformedRes.ok, false);
  assert.equal(malformedRes.status, 405);
});
