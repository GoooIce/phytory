import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CONFINED_ARTIFACT_OFFLINE_CSP,
  CONFINED_ASSET_ALLOWED_METHODS,
  CONFINED_ASSET_ROUTE_PREFIX,
  CONFINED_ASSET_SANDBOX_CSP,
  CONFINED_MEDIA_MAX_BYTES,
  CONFINED_SCENE_JSON_MAX_BYTES,
  PANEL_MIME_TYPES,
  WORKSPACE_MEDIA_MIME_TYPES,
  buildConfinedAssetBases,
  buildConfinedAssetResponseHeaders,
  checkConfinedAssetSize,
  extractRawUrlPathname,
  isAllowedConfinedAssetOrigin,
  isAllowedConfinedAssetReferer,
  isConfinedAssetRoutePathname,
  normalizeConfinedArtifactId,
  normalizeConfinedWorkspaceId,
  parseConfinedAssetPathname,
} from '../src/confined-asset-contract.mjs';

test('extended static MIME allowlists cover 3D, WASM, and raster media while keeping workspace media non-executable', () => {
  assert.equal(CONFINED_ASSET_ROUTE_PREFIX, '/workspace-assets/');
  assert.equal(isConfinedAssetRoutePathname('/workspace-assets'), true);
  assert.equal(isConfinedAssetRoutePathname('/workspace-assets/ws-1/media/a.png'), true);
  assert.equal(isConfinedAssetRoutePathname('/domain-packs/retired/index.html'), false);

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

  // Workspace media allowlist must never serve executable web documents
  for (const ext of ['.html', '.htm', '.js', '.mjs', '.svg', '.json']) {
    assert.equal(Object.hasOwn(WORKSPACE_MEDIA_MIME_TYPES, ext), false);
  }
  assert.equal(WORKSPACE_MEDIA_MIME_TYPES['.webp'], 'image/webp');
  assert.equal(WORKSPACE_MEDIA_MIME_TYPES['.glb'], 'model/gltf-binary');
  assert.equal(WORKSPACE_MEDIA_MIME_TYPES['.csv'], 'text/csv; charset=utf-8');
  assert.equal(WORKSPACE_MEDIA_MIME_TYPES['.tsv'], 'text/tab-separated-values; charset=utf-8');
  assert.equal(WORKSPACE_MEDIA_MIME_TYPES['.obj'], 'model/obj');
  assert.equal(WORKSPACE_MEDIA_MIME_TYPES['.stl'], 'model/stl');
  assert.equal(WORKSPACE_MEDIA_MIME_TYPES['.pdb'], 'chemical/x-pdb');
  assert.equal(PANEL_MIME_TYPES['.csv'], 'text/csv; charset=utf-8');
  assert.equal(PANEL_MIME_TYPES['.tsv'], 'text/tab-separated-values; charset=utf-8');
  assert.deepEqual([...CONFINED_ASSET_ALLOWED_METHODS], ['GET', 'HEAD']);
});

test('parseConfinedAssetPathname parses workspace-artifact routes and rejects traversal, bad encoding, hidden files, and executable extras', () => {
  const indexDefault = parseConfinedAssetPathname('/workspace-assets/ws-case-01/.phytory/artifacts/micro-app-1/');
  assert.equal(indexDefault.ok, true);
  assert.equal(indexDefault.kind, 'workspace-artifact');
  assert.equal(indexDefault.workspaceId, 'ws-case-01');
  assert.equal(indexDefault.artifactId, 'micro-app-1');
  assert.equal(indexDefault.relPath, '.phytory/artifacts/micro-app-1/index.html');
  assert.equal(indexDefault.mimeType, 'text/html; charset=utf-8');
  assert.equal(indexDefault.sandboxCsp, false);

  const glb = parseConfinedAssetPathname('/workspace-assets/ws-case-01/.phytory/artifacts/micro-app-1/models/part-a.GLB');
  assert.equal(glb.ok, true);
  assert.equal(glb.kind, 'workspace-artifact');
  assert.equal(glb.mimeType, 'model/gltf-binary');
  assert.equal(glb.maxBytes, CONFINED_MEDIA_MAX_BYTES);

  const wasm = parseConfinedAssetPathname('/workspace-assets/ws-case-01/.phytory/artifacts/micro-app-1/runtime/decoder.wasm');
  assert.equal(wasm.ok, true);
  assert.equal(wasm.mimeType, 'application/wasm');

  // Bad percent encoding -> 400
  const badEncoding = parseConfinedAssetPathname('/workspace-assets/ws-case-01/.phytory/artifacts/micro-app-1/%E0%A4%A.html');
  assert.equal(badEncoding.ok, false);
  assert.equal(badEncoding.status, 400);

  // Traversal / backslash / null byte / encoded slashes / hidden files -> 403
  for (const badPath of [
    '/workspace-assets/ws-case-01/.phytory/artifacts/micro-app-1/../secret.json',
    '/workspace-assets/ws-case-01/.phytory/artifacts/micro-app-1/%2e%2e/secret.json',
    '/workspace-assets/ws-case-01/.phytory/artifacts/micro-app-1/%2E%2E/secret.json',
    '/workspace-assets/ws-case-01/.phytory/artifacts/micro-app-1/sub%2f..%2fsecret.json',
    '/workspace-assets/ws-case-01/.phytory/artifacts/micro-app-1/sub\\index.html',
    '/workspace-assets/ws-case-01/.phytory/artifacts/micro-app-1/sub%5cindex.html',
    '/workspace-assets/ws-case-01/.phytory/artifacts/micro-app-1/index.html%00.png',
    '/workspace-assets/ws-case-01/.phytory/artifacts/micro-app-1/./index.html',
    '/workspace-assets/ws-case-01/.phytory/artifacts/micro-app-1/.env',
    '/workspace-assets/ws-case-01/.phytory/artifacts/micro-app-1/.git/config',
    '/workspace-assets/ws-case-01/.phytory/artifacts/micro-app-1/script.sh',
  ]) {
    const res = parseConfinedAssetPathname(badPath);
    assert.equal(res.ok, false, `Expected reject for ${badPath}`);
    assert.equal(res.status, 403, `Expected 403 for ${badPath}, got ${res.status} (${res.reason})`);
  }

  // Invalid artifactId -> 400
  const invalidArtifact = parseConfinedAssetPathname('/workspace-assets/ws-case-01/.phytory/artifacts/bad!id/index.html');
  assert.equal(invalidArtifact.ok, false);
  assert.equal(invalidArtifact.status, 400);
});

test('parseConfinedAssetPathname enforces workspace media allowlist, confined .phytory/scenes/*.json, and ledger blocking', () => {
  const media = parseConfinedAssetPathname('/workspace-assets/ws-case-01/media/slice-01.webp');
  assert.equal(media.ok, true);
  assert.equal(media.kind, 'workspace-media');
  assert.equal(media.workspaceId, 'ws-case-01');
  assert.equal(media.relPath, 'media/slice-01.webp');
  assert.equal(media.mimeType, 'image/webp');
  assert.equal(media.maxBytes, CONFINED_MEDIA_MAX_BYTES);
  assert.equal(media.sandboxCsp, true);

  const scene = parseConfinedAssetPathname('/workspace-assets/ws-case-01/.phytory/scenes/view-1.json');
  assert.equal(scene.ok, true);
  assert.equal(scene.kind, 'workspace-scene');
  assert.equal(scene.workspaceId, 'ws-case-01');
  assert.equal(scene.relPath, '.phytory/scenes/view-1.json');
  assert.equal(scene.mimeType, 'application/json; charset=utf-8');
  assert.equal(scene.maxBytes, CONFINED_SCENE_JSON_MAX_BYTES);
  assert.equal(scene.sandboxCsp, true);

  const nestedScene = parseConfinedAssetPathname('/workspace-assets/ws-case-01/.phytory/scenes/stage-a/cam.json');
  assert.equal(nestedScene.ok, true);
  assert.equal(nestedScene.kind, 'workspace-scene');

  const csvData = parseConfinedAssetPathname('/workspace-assets/ws-case-01/datasets/cohort.csv');
  assert.equal(csvData.ok, true);
  assert.equal(csvData.kind, 'workspace-media');
  assert.equal(csvData.mimeType, 'text/csv; charset=utf-8');

  const tsvData = parseConfinedAssetPathname('/workspace-assets/ws-case-01/datasets/summary.tsv');
  assert.equal(tsvData.ok, true);
  assert.equal(tsvData.kind, 'workspace-media');
  assert.equal(tsvData.mimeType, 'text/tab-separated-values; charset=utf-8');

  const runtimeBridge = parseConfinedAssetPathname('/workspace-assets/__runtime__/phytory-artifact-bridge.js');
  assert.equal(runtimeBridge.ok, true);
  assert.equal(runtimeBridge.kind, 'runtime-asset');
  assert.equal(runtimeBridge.assetName, 'phytory-artifact-bridge.js');
  assert.equal(runtimeBridge.mimeType, 'text/javascript; charset=utf-8');

  const unknownRuntime = parseConfinedAssetPathname('/workspace-assets/__runtime__/unknown.js');
  assert.equal(unknownRuntime.ok, false);
  assert.equal(unknownRuntime.status, 404);

  const ledgerCsv = parseConfinedAssetPathname('/workspace-assets/ws-case-01/.phytory/human-records/private.csv');
  assert.equal(ledgerCsv.ok, false);
  assert.equal(ledgerCsv.status, 403);

  // Non-whitelisted files, arbitrary JSON, hidden dirs, node_modules, and ledgers -> 403
  for (const badPath of [
    '/workspace-assets/ws-case-01/config.json',
    '/workspace-assets/ws-case-01/.phytory/config.json',
    '/workspace-assets/ws-case-01/.phytory/human-records/rec-1.json',
    '/workspace-assets/ws-case-01/.phytory/human-records/scan.png',
    '/workspace-assets/ws-case-01/.phytory/human-decisions/dec-1.json',
    '/workspace-assets/ws-case-01/.phytory/scenes/.secret.json',
    '/workspace-assets/ws-case-01/.phytory/scenes/payload.html',
    '/workspace-assets/ws-case-01/.env',
    '/workspace-assets/ws-case-01/.git/config',
    '/workspace-assets/ws-case-01/.venv/logo.png',
    '/workspace-assets/ws-case-01/node_modules/pkg/logo.png',
    '/workspace-assets/ws-case-01/index.html',
    '/workspace-assets/ws-case-01/app.js',
    '/workspace-assets/ws-case-01/diagram.svg',
    '/workspace-assets/ws-case-01/notes.txt',
    '/workspace-assets/ws-case-01/%2e%2e/other-case/img.png',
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

  const artifactHeaders = buildConfinedAssetResponseHeaders({
    mimeType: 'text/html; charset=utf-8',
    kind: 'workspace-artifact',
    byteLength: 128,
  });
  assert.equal(artifactHeaders['access-control-allow-origin'], '*');
  assert.equal(artifactHeaders['cross-origin-resource-policy'], 'cross-origin');
  assert.equal(artifactHeaders['x-content-type-options'], 'nosniff');
  assert.equal(artifactHeaders['cache-control'], 'no-store');
  assert.equal(artifactHeaders['content-length'], '128');
  assert.equal(artifactHeaders['content-security-policy'], CONFINED_ARTIFACT_OFFLINE_CSP);
  assert.match(CONFINED_ARTIFACT_OFFLINE_CSP, /default-src 'none'/);
  assert.match(CONFINED_ARTIFACT_OFFLINE_CSP, /connect-src 'none'/);
  assert.match(CONFINED_ARTIFACT_OFFLINE_CSP, /phytory-app:\/\/app\/workspace-assets\//);
  assert.doesNotMatch(CONFINED_ARTIFACT_OFFLINE_CSP, /127\.0\.0\.1:\*|localhost:\*/);
  assert.match(CONFINED_ARTIFACT_OFFLINE_CSP, /object-src 'none'/);
  assert.match(CONFINED_ARTIFACT_OFFLINE_CSP, /base-uri 'none'/);
  assert.match(CONFINED_ARTIFACT_OFFLINE_CSP, /form-action 'none'/);
  assert.doesNotMatch(CONFINED_ARTIFACT_OFFLINE_CSP, /'self'/, "opaque Origin: null documents must not rely on 'self'");
  assert.doesNotMatch(CONFINED_ARTIFACT_OFFLINE_CSP, /\bhttps:|\bwss?:|cdn\./i);

  const ipv4Headers = buildConfinedAssetResponseHeaders({
    mimeType: 'text/html; charset=utf-8',
    kind: 'workspace-artifact',
    byteLength: 128,
    expectedSameOrigin: 'http://127.0.0.1:3080',
  });
  assert.match(ipv4Headers['content-security-policy'], /script-src http:\/\/127\.0\.0\.1:3080\/workspace-assets\/ phytory-app:\/\/app\/workspace-assets\//);
  assert.match(ipv4Headers['content-security-policy'], /connect-src 'none'/);
  assert.doesNotMatch(ipv4Headers['content-security-policy'], /127\.0\.0\.1:\*/);

  const ipv6Headers = buildConfinedAssetResponseHeaders({
    mimeType: 'text/html; charset=utf-8',
    kind: 'workspace-artifact',
    byteLength: 128,
    expectedSameOrigin: 'http://[::1]:4321',
  });
  assert.match(ipv6Headers['content-security-policy'], /script-src http:\/\/\[::1\]:4321\/workspace-assets\/ phytory-app:\/\/app\/workspace-assets\//);
  assert.match(ipv6Headers['content-security-policy'], /connect-src 'none'/);

  const offlineVizRoute = parseConfinedAssetPathname('/workspace-assets/__runtime__/phytory-offline-viz.js');
  assert.equal(offlineVizRoute.ok, true);
  if (offlineVizRoute.ok) {
    assert.equal(offlineVizRoute.kind, 'runtime-asset');
    assert.equal(offlineVizRoute.mimeType, 'text/javascript; charset=utf-8');
  }

  const workspaceHeaders = buildConfinedAssetResponseHeaders({
    mimeType: 'application/json; charset=utf-8',
    kind: 'workspace-scene',
    byteLength: 64,
  });
  assert.equal(workspaceHeaders['content-security-policy'], CONFINED_ASSET_SANDBOX_CSP);

  // Relative asset bases never expose absolute paths
  assert.equal(normalizeConfinedWorkspaceId('/srv/host/case-1'), null);
  assert.equal(normalizeConfinedWorkspaceId('../escape'), null);
  assert.equal(normalizeConfinedWorkspaceId('ws-case-01'), 'ws-case-01');
  assert.equal(normalizeConfinedArtifactId('micro-app-1'), 'micro-app-1');
  assert.equal(normalizeConfinedArtifactId('../escape'), null);
  assert.equal(
    extractRawUrlPathname('phytory-app://app/workspace-assets/ws-case-01/%2e%2e/secret.json?x=1'),
    '/workspace-assets/ws-case-01/%2e%2e/secret.json',
  );
  assert.equal(
    extractRawUrlPathname('/workspace-assets/ws-case-01/sub/%2e%2e/index.html?v=2#top'),
    '/workspace-assets/ws-case-01/sub/%2e%2e/index.html',
  );

  assert.deepEqual(
    buildConfinedAssetBases({ workspaceId: 'ws-case-01', artifactId: 'micro-app-1' }),
    {
      workspace: '/workspace-assets/ws-case-01/',
      artifact: '/workspace-assets/ws-case-01/.phytory/artifacts/micro-app-1/',
    },
  );
  assert.equal(buildConfinedAssetBases({ workspaceId: '/abs/host/path' }), null);
});
