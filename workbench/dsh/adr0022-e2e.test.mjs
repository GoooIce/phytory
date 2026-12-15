import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import {
  CONFINED_ARTIFACT_OFFLINE_CSP,
  buildConfinedArtifactOfflineCsp,
} from '../../packages/workbench-protocols/src/confined-asset-contract.mjs'
import { createDesktopProtocolHandler } from '../../apps/desktop/src/protocol-proxy.mjs'
import { createConfinedAssetsHandler } from './confined-assets.mjs'

function mockReq(method, url, headers = {}) {
  const req = Readable.from([])
  req.method = method
  req.url = url
  req.headers = {
    host: '127.0.0.1:3080',
    ...headers,
  }
  return req
}

async function callDshHandler(handler, req) {
  const res = {
    status: 0,
    headers: {},
    body: Buffer.alloc(0),
    writeHead(status, headers = {}) {
      this.status = status
      this.headers = Object.fromEntries(
        Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]),
      )
    },
    end(chunk) {
      if (chunk !== undefined) {
        this.body = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
      }
    },
  }
  await handler(req, res)
  return res
}

function makeFakeGlbBytes(label = 'smoke-glb') {
  const jsonChunk = Buffer.from(JSON.stringify({ asset: { version: '2.0', generator: label } }), 'utf8')
  const pad = (4 - (jsonChunk.length % 4)) % 4
  const paddedJson = pad ? Buffer.concat([jsonChunk, Buffer.alloc(pad, 0x20)]) : jsonChunk
  const totalLen = 12 + 8 + paddedJson.length
  const header = Buffer.alloc(12)
  header.write('glTF', 0, 'ascii')
  header.writeUInt32LE(2, 4)
  header.writeUInt32LE(totalLen, 8)
  const chunkHdr = Buffer.alloc(8)
  chunkHdr.writeUInt32LE(paddedJson.length, 0)
  chunkHdr.writeUInt32LE(0x4e4f534a, 4)
  return Buffer.concat([header, chunkHdr, paddedJson])
}

function makeFakePngBytes() {
  return Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d])
}

test('ADR-0022 / ADR-0034 Confined Workspace Asset Routes E2E: serves confined workspace artifacts, scenes, and media with Electron/dsh parity and fails closed on escapes', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'adr0022-workspace-assets-e2e-'))
  t.after(() => rm(root, { recursive: true, force: true }))

  const shellDir = join(root, 'shell')
  const wsDir = join(root, 'ws-case-01')
  const artifactDir = join(wsDir, '.phytory', 'artifacts', 'micro-app-01')
  const outsideDir = join(root, 'outside-secret')
  await Promise.all([
    mkdir(shellDir, { recursive: true }),
    mkdir(artifactDir, { recursive: true }),
    mkdir(join(wsDir, 'models'), { recursive: true }),
    mkdir(join(wsDir, 'media'), { recursive: true }),
    mkdir(join(wsDir, 'notes'), { recursive: true }),
    mkdir(join(wsDir, '.phytory', 'scenes'), { recursive: true }),
    mkdir(join(wsDir, '.phytory', 'human-records'), { recursive: true }),
    mkdir(outsideDir, { recursive: true }),
  ])

  const outsideSecret = join(outsideDir, 'leak.bin')
  await writeFile(outsideSecret, Buffer.from('OUTSIDE_SECRET_DATA', 'utf8'))

  // Workspace Generative Micro-App Artifact files (.phytory/artifacts/<artifactId>/*)
  const artifactHtml = '<!doctype html><html><head><meta charset="utf-8"><script defer src="./app.js"></script></head><body><main id="app"></main></body></html>\n'
  const artifactJs = 'window.addEventListener("message", (event) => { if (event.source !== window.parent) return; });\n'
  await writeFile(join(artifactDir, 'index.html'), artifactHtml, 'utf8')
  await writeFile(join(artifactDir, 'app.js'), artifactJs, 'utf8')
  await symlink(outsideSecret, join(artifactDir, 'escape.js'))

  // Workspace confined media & scene assets + forbidden files
  const wsGlb = makeFakeGlbBytes('workspace-mesh')
  const wsPng = makeFakePngBytes()
  const scenePayload = {
    schemaVersion: 1,
    sceneId: 'scene-alpha-01',
    camera: { azimuth: 35, elevation: 18 },
    highlightedPart: 'part-02',
  }
  await writeFile(join(wsDir, 'models', 'specimen.glb'), wsGlb)
  await writeFile(join(wsDir, 'media', 'slice-01.png'), wsPng)
  await writeFile(join(wsDir, '.phytory', 'scenes', 'smoke-scene.json'), JSON.stringify(scenePayload, null, 2), 'utf8')
  await writeFile(join(wsDir, '.phytory', 'human-records', 'private.json'), '{"record":"ledger-only"}\n', 'utf8')
  await writeFile(join(wsDir, 'notes', 'secret.txt'), 'not whitelisted in workspace route\n', 'utf8')
  await writeFile(join(wsDir, 'config.json'), '{"token":"do-not-serve"}\n', 'utf8')
  await writeFile(join(wsDir, 'active.html'), '<html><body>active doc outside artifacts blocked</body></html>', 'utf8')
  await symlink(outsideSecret, join(wsDir, 'media', 'symlink-escape.png'))

  const workspaceId = 'ws-case-01'
  let safeMode = false
  const resolveWorkspaceRootById = async (id) => (id === workspaceId ? wsDir : null)

  const mockCtx = {
    workspaceRegistry: {
      get: (id) => (id === workspaceId ? { id: workspaceId, path: wsDir } : undefined),
    },
  }
  const confinedAssetHandler = createConfinedAssetsHandler(mockCtx, {
    resolveWorkspaceRootById,
    isSafeMode: () => safeMode,
  })
  const protocolHandler = createDesktopProtocolHandler({
    shellDir,
    getHostSession: () => null,
    resolveWorkspaceRootById,
    isSafeMode: () => safeMode,
  })

  async function fetchBoth(pathname, { method = 'GET', origin = 'null', rawUrl = false } = {}) {
    const reqHeaders = origin !== undefined ? { origin } : {}
    const desktopReq = rawUrl
      ? { url: `phytory-app://app${pathname}`, method, headers: new Headers(reqHeaders) }
      : new Request(`phytory-app://app${pathname}`, {
          method,
          headers: reqHeaders,
        })
    const desktopRes = await protocolHandler(desktopReq)
    const desktopBody = Buffer.from(await desktopRes.arrayBuffer())

    const dshRes = await callDshHandler(
      confinedAssetHandler,
      mockReq(method, pathname, reqHeaders),
    )
    return {
      desktop: {
        status: desktopRes.status,
        headers: Object.fromEntries(desktopRes.headers.entries()),
        body: desktopBody,
      },
      dsh: {
        status: dshRes.status,
        headers: dshRes.headers,
        body: dshRes.body,
      },
    }
  }

  // 1. Artifact HTML + JS served cleanly under Origin: null with Electron/dsh parity
  const htmlFetch = await fetchBoth(`/workspace-assets/${workspaceId}/.phytory/artifacts/micro-app-01/index.html`)
  const jsFetch = await fetchBoth(`/workspace-assets/${workspaceId}/.phytory/artifacts/micro-app-01/app.js`)
  for (const [assetName, assetRes] of [
    ['index.html', htmlFetch],
    ['app.js', jsFetch],
  ]) {
    for (const [label, res] of Object.entries(assetRes)) {
      assert.equal(res.status, 200, `${label}: artifact ${assetName} must return 200`)
      assert.equal(res.headers['access-control-allow-origin'], '*', `${label}: CORS header required for opaque sandbox`)
      assert.equal(res.headers['cross-origin-resource-policy'], 'cross-origin', `${label}: CORP required`)
      assert.equal(res.headers['x-content-type-options'], 'nosniff', `${label}: nosniff required`)
      assert.equal(res.headers['cache-control'], 'no-store', `${label}: no-store required`)
      const expectedCsp = label === 'desktop'
        ? CONFINED_ARTIFACT_OFFLINE_CSP
        : buildConfinedArtifactOfflineCsp('http://127.0.0.1:3080')
      assert.equal(res.headers['content-security-policy'], expectedCsp, `${label}: offline artifact CSP required`)
    }
  }
  assert.equal(htmlFetch.desktop.body.toString('utf8'), artifactHtml)
  assert.equal(htmlFetch.dsh.body.toString('utf8'), artifactHtml)
  assert.equal(jsFetch.desktop.body.toString('utf8'), artifactJs)
  assert.equal(jsFetch.dsh.body.toString('utf8'), artifactJs)

  // 1b. Built-in offline runtime bridge script served with Electron/dsh parity
  const bridgeFetch = await fetchBoth('/workspace-assets/__runtime__/phytory-artifact-bridge.js')
  for (const [label, res] of Object.entries(bridgeFetch)) {
    assert.equal(res.status, 200, `${label}: bridge script must return 200`)
    assert.equal(res.headers['content-type'], 'text/javascript; charset=utf-8')
    assert.match(res.body.toString('utf8'), /PhytoryArtifactBridge/)
  }

  // 2. Confined workspace media & scene fetches under Origin: null
  const allowedAssets = [
    {
      path: `/workspace-assets/${workspaceId}/models/specimen.glb`,
      mime: 'model/gltf-binary',
      bytes: wsGlb,
    },
    {
      path: `/workspace-assets/${workspaceId}/media/slice-01.png`,
      mime: 'image/png',
      bytes: wsPng,
    },
    {
      path: `/workspace-assets/${workspaceId}/.phytory/scenes/smoke-scene.json`,
      mime: 'application/json; charset=utf-8',
      bytes: Buffer.from(JSON.stringify(scenePayload, null, 2), 'utf8'),
    },
  ]

  for (const item of allowedAssets) {
    const both = await fetchBoth(item.path, { origin: 'null' })
    for (const [label, res] of Object.entries(both)) {
      assert.equal(res.status, 200, `${label}: ${item.path} must return 200`)
      assert.equal(res.headers['content-type'], item.mime, `${label}: MIME mismatch for ${item.path}`)
      assert.equal(res.headers['access-control-allow-origin'], '*', `${label}: CORS mismatch`)
      assert.equal(res.headers['x-content-type-options'], 'nosniff', `${label}: nosniff mismatch`)
      assert.equal(res.headers['cache-control'], 'no-store', `${label}: cache-control mismatch`)
      assert.equal(res.headers['content-security-policy'], "default-src 'none'; sandbox", `${label}: sandbox CSP required`)
      assert.deepEqual(res.body, item.bytes, `${label}: byte content mismatch for ${item.path}`)
    }
  }

  // 3. Fail-closed parity checks: traversal, percent-encoded escape, symlinks, unauthorized origin, ledger, non-whitelisted files, POST
  const rejectedCases = [
    {
      name: 'encoded traversal in workspace',
      path: `/workspace-assets/${workspaceId}/%2e%2e/outside-secret/leak.bin`,
      rawUrl: true,
      expectedStatus: 403,
    },
    {
      name: 'encoded slash escape in workspace',
      path: `/workspace-assets/${workspaceId}/media%2f..%2foutside.png`,
      expectedStatus: 403,
    },
    {
      name: 'artifact symlink escape',
      path: `/workspace-assets/${workspaceId}/.phytory/artifacts/micro-app-01/escape.js`,
      expectedStatus: 403,
    },
    {
      name: 'workspace media symlink escape',
      path: `/workspace-assets/${workspaceId}/media/symlink-escape.png`,
      expectedStatus: 403,
    },
    {
      name: 'unauthorized remote Origin',
      path: `/workspace-assets/${workspaceId}/media/slice-01.png`,
      origin: 'https://evil.example',
      expectedStatus: 403,
    },
    {
      name: 'ledger human-records isolation',
      path: `/workspace-assets/${workspaceId}/.phytory/human-records/private.json`,
      expectedStatus: 403,
    },
    {
      name: 'non-whitelisted workspace txt',
      path: `/workspace-assets/${workspaceId}/notes/secret.txt`,
      expectedStatus: 403,
    },
    {
      name: 'non-whitelisted workspace root json',
      path: `/workspace-assets/${workspaceId}/config.json`,
      expectedStatus: 403,
    },
    {
      name: 'non-whitelisted workspace root html outside .phytory/artifacts',
      path: `/workspace-assets/${workspaceId}/active.html`,
      expectedStatus: 403,
    },
    {
      name: 'unknown workspaceId',
      path: '/workspace-assets/ws-unknown/media/slice-01.png',
      expectedStatus: 404,
    },
    {
      name: 'non-GET/HEAD method rejected',
      path: `/workspace-assets/${workspaceId}/media/slice-01.png`,
      method: 'POST',
      expectedStatus: 405,
    },
  ]

  for (const tc of rejectedCases) {
    const both = await fetchBoth(tc.path, {
      method: tc.method ?? 'GET',
      origin: tc.origin ?? 'null',
      rawUrl: tc.rawUrl === true,
    })
    for (const [label, res] of Object.entries(both)) {
      assert.equal(
        res.status,
        tc.expectedStatus,
        `${label}: ${tc.name} expected ${tc.expectedStatus}, got ${res.status}`,
      )
      assert.equal(res.headers['content-type'], 'application/json; charset=utf-8', `${label}: ${tc.name} JSON content-type required`)
      assert.equal(res.headers['cache-control'], 'no-store', `${label}: ${tc.name} no-store required`)
      assert.equal(res.headers['x-content-type-options'], 'nosniff', `${label}: ${tc.name} nosniff required`)
      if (tc.expectedStatus === 405) {
        assert.equal(res.headers.allow, 'GET, HEAD', `${label}: ${tc.name} Allow header required`)
      }
      const parsedError = JSON.parse(res.body.toString('utf8'))
      assert.equal(typeof parsedError.error, 'string')
      assert.ok(parsedError.error.length > 0)
    }
    assert.deepEqual(
      JSON.parse(both.desktop.body.toString('utf8')),
      JSON.parse(both.dsh.body.toString('utf8')),
      `Desktop and dsh must emit identical error JSON for ${tc.name}`,
    )

    if (!tc.method || tc.method === 'GET') {
      const bothHead = await fetchBoth(tc.path, {
        method: 'HEAD',
        origin: tc.origin ?? 'null',
        rawUrl: tc.rawUrl === true,
      })
      for (const [label, res] of Object.entries(bothHead)) {
        assert.equal(res.status, tc.expectedStatus, `${label} HEAD: ${tc.name} expected ${tc.expectedStatus}`)
        assert.equal(res.headers['cache-control'], 'no-store')
        assert.equal(res.headers['x-content-type-options'], 'nosniff')
        assert.equal(res.body.length, 0)
      }
    }
  }

  // 4. Safe-mode Desktop/Web parity (both return 403 safe_mode_active on GET + empty body on HEAD)
  safeMode = true
  for (const method of ['GET', 'HEAD']) {
    const both = await fetchBoth(
      `/workspace-assets/${workspaceId}/.phytory/artifacts/micro-app-01/index.html`,
      { method, origin: 'null' },
    )
    assert.equal(both.desktop.status, 403)
    assert.equal(both.dsh.status, 403)
    if (method === 'HEAD') {
      assert.equal(both.desktop.body.length, 0)
      assert.equal(both.dsh.body.length, 0)
    } else {
      assert.deepEqual(JSON.parse(both.desktop.body.toString('utf8')), { error: 'safe_mode_active' })
      assert.deepEqual(JSON.parse(both.dsh.body.toString('utf8')), { error: 'safe_mode_active' })
    }
  }
})
