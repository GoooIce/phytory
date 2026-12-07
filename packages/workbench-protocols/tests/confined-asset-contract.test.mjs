import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CONFINED_ASSET_ALLOWED_METHODS,
  CONFINED_ASSET_SANDBOX_CSP,
  CONFINED_MEDIA_MAX_BYTES,
  CONFINED_SCENE_JSON_MAX_BYTES,
  DATASET_ASSET_MIME_TYPES,
  PANEL_MIME_TYPES,
  WORKSPACE_MEDIA_MIME_TYPES,
  buildConfinedAssetBases,
  buildConfinedAssetResponseHeaders,
  checkConfinedAssetSize,
  extractPackIdFromIsolatedPanelUrl,
  extractRawUrlPathname,
  isAllowedConfinedAssetOrigin,
  isAllowedConfinedAssetReferer,
  normalizeConfinedWorkspaceId,
  parseConfinedAssetPathname,
} from '../src/confined-asset-contract.mjs';

test('extended static MIME allowlists cover ADR-0022 3D, WASM, and raster media while keeping dataset/workspace non-executable', () => {
  assert.equal(PANEL_MIME_TYPES['.glb'], 'model/gltf-binary');
  assert.equal(PANEL_MIME_TYPES['.gltf'], 'model/gltf+json');
  assert.equal(PANEL_MIME_TYPES['.bin'], 'application/octet-stream');
  assert.equal(PANEL_MIME_TYPES['.wasm'], 'application/wasm');
  assert.equal(PANEL_MIME_TYPES['.jpg'], 'image/jpeg');
  assert.equal(PANEL_MIME_TYPES['.jpeg'], 'image/jpeg');
  assert.equal(PANEL_MIME_TYPES['.webp'], 'image/webp');
  assert.equal(PANEL_MIME_TYPES['.html'], 'text/html; charset=utf-8');
  assert.equal(PANEL_MIME_TYPES['.js'], 'text/javascript; charset=utf-8');
  assert.equal(PANEL_MIME_TYPES['.png'], 'image/png');

  // Dataset and workspace allowlists must never serve executable web documents
  for (const ext of ['.html', '.htm', '.js', '.mjs', '.svg']) {
    assert.equal(Object.hasOwn(DATASET_ASSET_MIME_TYPES, ext), false);
    assert.equal(Object.hasOwn(WORKSPACE_MEDIA_MIME_TYPES, ext), false);
  }
  assert.equal(DATASET_ASSET_MIME_TYPES['.glb'], 'model/gltf-binary');
  assert.equal(DATASET_ASSET_MIME_TYPES['.wasm'], 'application/wasm');
  assert.equal(WORKSPACE_MEDIA_MIME_TYPES['.webp'], 'image/webp');
  assert.equal(WORKSPACE_MEDIA_MIME_TYPES['.glb'], 'model/gltf-binary');
  assert.equal(Object.hasOwn(WORKSPACE_MEDIA_MIME_TYPES, '.json'), false);
  assert.deepEqual([...CONFINED_ASSET_ALLOWED_METHODS], ['GET', 'HEAD']);
});

test('parseConfinedAssetPathname parses pack panel routes and rejects traversal, bad encoding, hidden files, and executable extras', () => {
  const indexDefault = parseConfinedAssetPathname('/domain-packs/sample-pack/');
  assert.equal(indexDefault.ok, true);
  assert.equal(indexDefault.kind, 'panel');
  assert.equal(indexDefault.packId, 'sample-pack');
  assert.equal(indexDefault.relPath, 'index.html');
  assert.equal(indexDefault.mimeType, 'text/html; charset=utf-8');
  assert.equal(indexDefault.sandboxCsp, false);

  const glb = parseConfinedAssetPathname('/domain-packs/sample-pack/models/part-a.GLB');
  assert.equal(glb.ok, true);
  assert.equal(glb.kind, 'panel');
  assert.equal(glb.mimeType, 'model/gltf-binary');
  assert.equal(glb.maxBytes, CONFINED_MEDIA_MAX_BYTES);

  const wasm = parseConfinedAssetPathname('/domain-packs/sample-pack/runtime/decoder.wasm');
  assert.equal(wasm.ok, true);
  assert.equal(wasm.mimeType, 'application/wasm');

  // Bad percent encoding -> 400
  const badEncoding = parseConfinedAssetPathname('/domain-packs/sample-pack/%E0%A4%A.html');
  assert.equal(badEncoding.ok, false);
  assert.equal(badEncoding.status, 400);

  // Traversal / backslash / null byte / encoded slashes -> 403
  for (const badPath of [
    '/domain-packs/sample-pack/../manifest.json',
    '/domain-packs/sample-pack/%2e%2e/manifest.json',
    '/domain-packs/sample-pack/%2E%2E/manifest.json',
    '/domain-packs/sample-pack/sub%2f..%2fmanifest.json',
    '/domain-packs/sample-pack/sub\\index.html',
    '/domain-packs/sample-pack/sub%5cindex.html',
    '/domain-packs/sample-pack/index.html%00.png',
    '/domain-packs/sample-pack/./index.html',
    '/domain-packs/sample-pack/.env',
    '/domain-packs/sample-pack/.git/config',
    '/domain-packs/sample-pack/script.sh',
  ]) {
    const res = parseConfinedAssetPathname(badPath);
    assert.equal(res.ok, false, `Expected reject for ${badPath}`);
    assert.equal(res.status, 403, `Expected 403 for ${badPath}, got ${res.status} (${res.reason})`);
  }

  // Invalid packId -> 400
  const invalidPack = parseConfinedAssetPathname('/domain-packs/Bad_Pack/index.html');
  assert.equal(invalidPack.ok, false);
  assert.equal(invalidPack.status, 400);
});

test('parseConfinedAssetPathname enforces dataset slot route contract', () => {
  const okGlb = parseConfinedAssetPathname('/domain-packs/sample-pack/datasets/atlas-core/meshes/item.glb');
  assert.equal(okGlb.ok, true);
  assert.equal(okGlb.kind, 'dataset');
  assert.equal(okGlb.packId, 'sample-pack');
  assert.equal(okGlb.slotId, 'atlas-core');
  assert.equal(okGlb.relPath, 'meshes/item.glb');
  assert.equal(okGlb.mimeType, 'model/gltf-binary');
  assert.equal(okGlb.maxBytes, CONFINED_MEDIA_MAX_BYTES);
  assert.equal(okGlb.sandboxCsp, true);

  const okJson = parseConfinedAssetPathname('/domain-packs/sample-pack/datasets/core_v1/catalog.json');
  assert.equal(okJson.ok, true);
  assert.equal(okJson.kind, 'dataset');
  assert.equal(okJson.mimeType, 'application/json; charset=utf-8');

  // Disallowed active types, hidden paths, traversal in dataset slots -> 403
  for (const badPath of [
    '/domain-packs/sample-pack/datasets/atlas-core/index.html',
    '/domain-packs/sample-pack/datasets/atlas-core/run.js',
    '/domain-packs/sample-pack/datasets/atlas-core/vector.svg',
    '/domain-packs/sample-pack/datasets/atlas-core/.env',
    '/domain-packs/sample-pack/datasets/atlas-core/.git/HEAD',
    '/domain-packs/sample-pack/datasets/atlas-core/%2e%2e/secret.json',
    '/domain-packs/sample-pack/datasets/atlas-core/sub\\mesh.glb',
  ]) {
    const res = parseConfinedAssetPathname(badPath);
    assert.equal(res.ok, false, `Expected reject for ${badPath}`);
    assert.equal(res.status, 403, `Expected 403 for ${badPath}, got ${res.status}`);
  }

  // Missing file segment under dataset slot -> 404
  const missingFile = parseConfinedAssetPathname('/domain-packs/sample-pack/datasets/atlas-core');
  assert.equal(missingFile.ok, false);
  assert.equal(missingFile.status, 404);
});

test('parseConfinedAssetPathname enforces workspace media allowlist, confined .phytory/scenes/*.json, and ledger blocking', () => {
  const media = parseConfinedAssetPathname('/domain-packs/sample-pack/workspace/ws-case-01/media/slice-01.webp');
  assert.equal(media.ok, true);
  assert.equal(media.kind, 'workspace-media');
  assert.equal(media.workspaceId, 'ws-case-01');
  assert.equal(media.relPath, 'media/slice-01.webp');
  assert.equal(media.mimeType, 'image/webp');
  assert.equal(media.maxBytes, CONFINED_MEDIA_MAX_BYTES);
  assert.equal(media.sandboxCsp, true);

  const scene = parseConfinedAssetPathname('/domain-packs/sample-pack/workspace/ws-case-01/.phytory/scenes/view-1.json');
  assert.equal(scene.ok, true);
  assert.equal(scene.kind, 'workspace-scene');
  assert.equal(scene.workspaceId, 'ws-case-01');
  assert.equal(scene.relPath, '.phytory/scenes/view-1.json');
  assert.equal(scene.mimeType, 'application/json; charset=utf-8');
  assert.equal(scene.maxBytes, CONFINED_SCENE_JSON_MAX_BYTES);
  assert.equal(scene.sandboxCsp, true);

  const nestedScene = parseConfinedAssetPathname('/domain-packs/sample-pack/workspace/ws-case-01/.phytory/scenes/stage-a/cam.json');
  assert.equal(nestedScene.ok, true);
  assert.equal(nestedScene.kind, 'workspace-scene');

  // Non-whitelisted files, arbitrary JSON, hidden dirs, node_modules, and ledgers -> 403
  for (const badPath of [
    '/domain-packs/sample-pack/workspace/ws-case-01/config.json',
    '/domain-packs/sample-pack/workspace/ws-case-01/.phytory/config.json',
    '/domain-packs/sample-pack/workspace/ws-case-01/.phytory/human-records/rec-1.json',
    '/domain-packs/sample-pack/workspace/ws-case-01/.phytory/human-records/scan.png',
    '/domain-packs/sample-pack/workspace/ws-case-01/.phytory/human-decisions/dec-1.json',
    '/domain-packs/sample-pack/workspace/ws-case-01/.phytory/scenes/.secret.json',
    '/domain-packs/sample-pack/workspace/ws-case-01/.phytory/scenes/payload.html',
    '/domain-packs/sample-pack/workspace/ws-case-01/.env',
    '/domain-packs/sample-pack/workspace/ws-case-01/.git/config',
    '/domain-packs/sample-pack/workspace/ws-case-01/.venv/logo.png',
    '/domain-packs/sample-pack/workspace/ws-case-01/node_modules/pkg/logo.png',
    '/domain-packs/sample-pack/workspace/ws-case-01/index.html',
    '/domain-packs/sample-pack/workspace/ws-case-01/app.js',
    '/domain-packs/sample-pack/workspace/ws-case-01/diagram.svg',
    '/domain-packs/sample-pack/workspace/ws-case-01/notes.txt',
    '/domain-packs/sample-pack/workspace/ws-case-01/%2e%2e/other-case/img.png',
  ]) {
    const res = parseConfinedAssetPathname(badPath);
    assert.equal(res.ok, false, `Expected reject for ${badPath}`);
    assert.equal(res.status, 403, `Expected 403 for ${badPath}, got ${res.status} (${res.reason})`);
  }
});

test('origin/referer checks, size caps, response headers, and relative asset bases preserve security invariants', () => {
  assert.equal(isAllowedConfinedAssetOrigin(null, 'phytory-app://app'), true);
  assert.equal(isAllowedConfinedAssetOrigin('null', 'phytory-app://app'), true);
  assert.equal(isAllowedConfinedAssetOrigin('phytory-app://app', 'phytory-app://app'), true);
  assert.equal(isAllowedConfinedAssetOrigin('https://evil.example', 'phytory-app://app'), false);
  assert.equal(isAllowedConfinedAssetOrigin('http://127.0.0.1:9999', 'http://127.0.0.1:3080'), false);
  assert.equal(isAllowedConfinedAssetOrigin('http://127.0.0.1:3080', 'http://127.0.0.1:3080'), true);

  assert.equal(isAllowedConfinedAssetReferer(null, 'http://127.0.0.1:3080'), true);
  assert.equal(isAllowedConfinedAssetReferer('null', 'http://127.0.0.1:3080'), true);
  assert.equal(isAllowedConfinedAssetReferer('http://127.0.0.1:3080/session', 'http://127.0.0.1:3080'), true);
  assert.equal(isAllowedConfinedAssetReferer('https://evil.example/page', 'http://127.0.0.1:3080'), false);

  assert.equal(checkConfinedAssetSize(1024, CONFINED_SCENE_JSON_MAX_BYTES).ok, true);
  const tooLarge = checkConfinedAssetSize(CONFINED_SCENE_JSON_MAX_BYTES + 1, CONFINED_SCENE_JSON_MAX_BYTES);
  assert.equal(tooLarge.ok, false);
  assert.equal(tooLarge.status, 413);

  const panelHeaders = buildConfinedAssetResponseHeaders({
    mimeType: 'model/gltf-binary',
    kind: 'panel',
    byteLength: 128,
  });
  assert.equal(panelHeaders['access-control-allow-origin'], '*');
  assert.equal(panelHeaders['cross-origin-resource-policy'], 'cross-origin');
  assert.equal(panelHeaders['x-content-type-options'], 'nosniff');
  assert.equal(panelHeaders['cache-control'], 'no-store');
  assert.equal(panelHeaders['content-length'], '128');
  assert.equal(Object.hasOwn(panelHeaders, 'content-security-policy'), false);

  const datasetHeaders = buildConfinedAssetResponseHeaders({
    mimeType: 'model/gltf-binary',
    kind: 'dataset',
    byteLength: 256,
  });
  assert.equal(datasetHeaders['content-security-policy'], CONFINED_ASSET_SANDBOX_CSP);
  assert.equal(datasetHeaders['access-control-allow-origin'], '*');

  const workspaceHeaders = buildConfinedAssetResponseHeaders({
    mimeType: 'application/json; charset=utf-8',
    kind: 'workspace-scene',
    byteLength: 64,
  });
  assert.equal(workspaceHeaders['content-security-policy'], "default-src 'none'; sandbox");

  // Relative asset bases never expose absolute paths
  assert.equal(normalizeConfinedWorkspaceId('/srv/host/case-1'), null);
  assert.equal(normalizeConfinedWorkspaceId('../escape'), null);
  assert.equal(normalizeConfinedWorkspaceId('ws-case-01'), 'ws-case-01');
  assert.equal(extractPackIdFromIsolatedPanelUrl('/domain-packs/sample-pack/index.html'), 'sample-pack');
  assert.equal(extractPackIdFromIsolatedPanelUrl('https://evil.example/domain-packs/sample-pack/index.html'), null);
  assert.equal(
    extractRawUrlPathname('phytory-app://app/domain-packs/sample-pack/%2e%2e/manifest.json?x=1'),
    '/domain-packs/sample-pack/%2e%2e/manifest.json',
  );
  assert.equal(
    extractRawUrlPathname('/domain-packs/sample-pack/sub/%2e%2e/index.html?v=2#top'),
    '/domain-packs/sample-pack/sub/%2e%2e/index.html',
  );

  assert.deepEqual(
    buildConfinedAssetBases({ packId: 'sample-pack', workspaceId: 'ws-case-01' }),
    {
      panel: '/domain-packs/sample-pack/',
      datasets: '/domain-packs/sample-pack/datasets/',
      workspace: '/domain-packs/sample-pack/workspace/ws-case-01/',
    },
  );
  assert.deepEqual(
    buildConfinedAssetBases({ packId: 'sample-pack', workspaceId: '/abs/host/path' }),
    {
      panel: '/domain-packs/sample-pack/',
      datasets: '/domain-packs/sample-pack/datasets/',
      workspace: null,
    },
  );
});
