import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createDomainPackController } from '../../apps/desktop/src/domain-packs/controller.mjs'
import { createDesktopProtocolHandler } from '../../apps/desktop/src/protocol-proxy.mjs'
import { makeTestPackDirs } from '../../apps/desktop/tests/test-helpers.mjs'
import { createDomainPackHostRuntime } from './domain-pack-runtime.mjs'
import { createWorkspaceReportsHandler } from './workspace-reports.mjs'

const REPO_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const BUILT_SMOKE_PACK = join(REPO_ROOT, 'fixtures', 'smoke-fixture-pack.phytorypack')

function makePackDirs(root) {
  return makeTestPackDirs(root)
}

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
  // Minimal neutral binary payload with GLB header magic ("glTF", version 2)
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
  chunkHdr.writeUInt32LE(0x4e4f534a, 4) // JSON
  return Buffer.concat([header, chunkHdr, paddedJson])
}

function makeFakePngBytes() {
  // Standard 8-byte PNG signature + minimal IHDR-like marker bytes for MIME/binary round-trip verification
  return Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d])
}

test('ADR-0022 Seam D E2E: rebuilt smoke-fixture-pack.phytorypack admits isolated-panel preset & redaction-gated quick task, serves confined assets with Electron/dsh parity, and fails closed on escapes', async (t) => {
  assert.equal(existsSync(BUILT_SMOKE_PACK), true, 'Expected built fixtures/smoke-fixture-pack.phytorypack')

  const root = await mkdtemp(join(tmpdir(), 'adr0022-smoke-e2e-'))
  t.after(() => rm(root, { recursive: true, force: true }))

  const dirs = makePackDirs(root)
  const shellDir = join(root, 'shell')
  const dsDir = join(root, 'smoke-knowledge-ds')
  const wsDir = join(root, 'ws-case-01')
  const outsideDir = join(root, 'outside-secret')
  await Promise.all([
    mkdir(shellDir, { recursive: true }),
    mkdir(join(dsDir, 'knowledge'), { recursive: true }),
    mkdir(join(dsDir, 'models'), { recursive: true }),
    mkdir(join(dsDir, 'media'), { recursive: true }),
    mkdir(join(wsDir, 'models'), { recursive: true }),
    mkdir(join(wsDir, 'media'), { recursive: true }),
    mkdir(join(wsDir, 'notes'), { recursive: true }),
    mkdir(join(wsDir, '.phytory', 'scenes'), { recursive: true }),
    mkdir(join(wsDir, '.phytory', 'human-records'), { recursive: true }),
    mkdir(outsideDir, { recursive: true }),
  ])

  const outsideSecret = join(outsideDir, 'leak.bin')
  await writeFile(outsideSecret, Buffer.from('OUTSIDE_SECRET_DATA', 'utf8'))

  // Dataset files (bound to smoke-knowledge)
  const dsGlb = makeFakeGlbBytes('dataset-mesh')
  const dsPng = makeFakePngBytes()
  await writeFile(join(dsDir, 'knowledge', 'index.md'), '---\nschemaVersion: "1.0"\n---\n# Neutral Smoke Knowledge\n', 'utf8')
  await writeFile(join(dsDir, 'models', 'sample-cube.glb'), dsGlb)
  await writeFile(join(dsDir, 'media', 'preview.png'), dsPng)
  await symlink(outsideSecret, join(dsDir, 'models', 'escape.glb'))

  // Workspace confined assets + forbidden files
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
  await writeFile(join(wsDir, 'active.html'), '<html><body>active doc blocked</body></html>', 'utf8')
  await symlink(outsideSecret, join(wsDir, 'media', 'symlink-escape.png'))

  // 1. Admit rebuilt smoke-fixture-pack.phytorypack via Desktop DomainPackController
  const ctrl = createDomainPackController({ dirs })
  t.after(() => ctrl.stopAllSidecars())
  await ctrl.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: false })

  const dry = await ctrl.importArchive({ archivePath: BUILT_SMOKE_PACK, confirmed: false })
  assert.equal(dry.ok, true)
  assert.equal(dry.summary.packId, 'smoke-fixture-pack')
  assert.equal(dry.summary.fileCount, 15)
  assert.equal(dry.summary.capabilities.quickTaskCount, 3)
  assert.ok(
    Array.isArray(dry.summary.redactionGatedQuickTasks)
      && dry.summary.redactionGatedQuickTasks.includes('smoke-redacted-brief'),
    'smoke-fixture-pack must declare smoke-redacted-brief as a redaction-gated quick task',
  )
  assert.ok(
    Array.isArray(dry.summary.reportPresets) && dry.summary.reportPresets.includes('smoke-stage-panel'),
    'smoke-fixture-pack must declare smoke-stage-panel isolated-panel reportPreset',
  )

  const installed = await ctrl.importArchive({ archivePath: BUILT_SMOKE_PACK, confirmed: true })
  assert.equal(installed.ok, true)

  const bindRes = await ctrl.bindDataset({
    packId: 'smoke-fixture-pack',
    requirementId: 'smoke-knowledge',
    directoryPath: dsDir,
  })
  assert.equal(bindRes.ok, true)

  const boot = await ctrl.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: false })
  assert.equal(boot.packs[0]?.status, 'ready')

  const overlay = ctrl.getOverlayContribution()
  assert.equal(overlay.domainExtensions.length, 1)

  // 2. Mount into BOTH dsh runtime AND Electron desktop protocol handler
  const workspaceId = 'ws-case-01'
  const resolveWorkspaceRootById = async (id) => (id === workspaceId ? wsDir : null)

  const dshRuntime = createDomainPackHostRuntime({
    domainExtensions: overlay.domainExtensions,
    domainPackBindings: overlay.domainPackBindings,
  })
  t.after(() => dshRuntime.dispose())

  const mockCtx = {
    workspaceRegistry: {
      get: (id) => (id === workspaceId ? { id: workspaceId, path: wsDir } : undefined),
    },
    sessions: { list: () => [], get: () => undefined },
  }
  const { metadataHandler, confinedAssetHandler } = dshRuntime.createExtensionsHandlers({
    ctx: mockCtx,
    resolveWorkspaceRootById,
  })
  const reportsHandler = createWorkspaceReportsHandler(mockCtx, {
    domainRuntime: dshRuntime,
    dshHome: join(root, 'dsh-home'),
  })

  const protocolHandler = createDesktopProtocolHandler({
    shellDir,
    getHostSession: () => null,
    confinedAssetLookup: ctrl.confinedAssetLookup,
    resolveWorkspaceRootById,
  })

  // 3. Extensions API exposes smoke-stage-panel preset & smoke-redacted-brief (redactionGate: true)
  const extRes = await callDshHandler(
    metadataHandler,
    mockReq('GET', '/thoughtdag/api/workbench/extensions?presetId=smoke-neutral'),
  )
  assert.equal(extRes.status, 200)
  const extJson = JSON.parse(extRes.body.toString('utf8'))
  assert.equal(extJson.isDomainMode, true)
  assert.equal(extJson.domainMode.quickTaskCount, 3)
  const redactedTask = extJson.quickTasks.find((qt) => qt.id === 'smoke-redacted-brief')
  assert.ok(redactedTask, 'smoke-redacted-brief must appear in quickTasks for smoke-neutral')
  assert.equal(redactedTask.redactionGate, true)
  assert.equal(redactedTask.entrySkill, 'smoke-summary-brief')

  const stagePreset = extJson.extensions[0]?.reportPresets?.find((p) => p.id === 'smoke-stage-panel')
  assert.ok(stagePreset, 'smoke-stage-panel must appear in extensions[0].reportPresets')
  assert.equal(stagePreset.mode, 'isolated-panel')
  assert.equal(stagePreset.isolatedPanelUrl, '/domain-packs/smoke-fixture-pack/index.html')
  assert.equal(stagePreset.readOnly, true)

  // 4. Workspace Reports API surfaces smoke-stage-panel ready isolated-panel card
  const reportsRes = await callDshHandler(
    reportsHandler,
    mockReq('GET', `/thoughtdag/api/workbench/reports/list?workspaceId=${workspaceId}`),
  )
  assert.equal(reportsRes.status, 200)
  const reportsJson = JSON.parse(reportsRes.body.toString('utf8'))
  const panelCard = reportsJson.cards.find((c) => c.id === 'smoke-stage-panel')
  assert.ok(panelCard, 'Workspace reports must include smoke-stage-panel isolated-panel card')
  assert.equal(panelCard.packId, 'smoke-fixture-pack')
  assert.equal(panelCard.status, 'ready')
  assert.equal(panelCard.isolatedPanelUrl, '/domain-packs/smoke-fixture-pack/index.html')

  // Helper to fetch through BOTH Electron protocol-proxy AND dsh confinedAssetHandler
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

  // 5. Panel HTML + classic deferred SDK bridge + panel.js served cleanly under Origin: null with Electron/dsh parity
  const panelFetch = await fetchBoth('/domain-packs/smoke-fixture-pack/index.html')
  const bridgeFetch = await fetchBoth('/domain-packs/smoke-fixture-pack/phytory-panel-bridge.js')
  const panelJsFetch = await fetchBoth('/domain-packs/smoke-fixture-pack/panel.js')
  for (const [assetName, assetRes] of [
    ['index.html', panelFetch],
    ['phytory-panel-bridge.js', bridgeFetch],
    ['panel.js', panelJsFetch],
  ]) {
    for (const [label, res] of Object.entries(assetRes)) {
      assert.equal(res.status, 200, `${label}: panel ${assetName} must return 200`)
      assert.equal(res.headers['access-control-allow-origin'], '*', `${label}: CORS header required for opaque sandbox`)
      assert.equal(res.headers['cross-origin-resource-policy'], 'cross-origin', `${label}: CORP required`)
      assert.equal(res.headers['x-content-type-options'], 'nosniff', `${label}: nosniff required`)
      assert.equal(res.headers['cache-control'], 'no-store', `${label}: no-store required`)
    }
  }
  const panelHtml = panelFetch.desktop.body.toString('utf8')
  const bridgeJs = bridgeFetch.desktop.body.toString('utf8')
  const panelJs = panelJsFetch.desktop.body.toString('utf8')
  assert.equal(panelHtml, panelFetch.dsh.body.toString('utf8'), 'Electron and dsh must serve identical panel HTML')
  assert.equal(bridgeJs, bridgeFetch.dsh.body.toString('utf8'), 'Electron and dsh must serve identical panel bridge script')
  assert.equal(panelJs, panelJsFetch.dsh.body.toString('utf8'), 'Electron and dsh must serve identical panel script')
  assert.match(panelHtml, /<script defer src="\.\/phytory-panel-bridge\.js"><\/script>/)
  assert.match(panelHtml, /<script defer src="\.\/panel\.js"><\/script>/)
  assert.doesNotMatch(`${panelHtml}\n${bridgeJs}\n${panelJs}`, /event\.origin\s*!==\s*window\.location\.origin/, 'Opaque-origin rejection bug must be removed')
  assert.doesNotMatch(`${panelHtml}\n${bridgeJs}\n${panelJs}`, /postMessage\([^)]*window\.location\.origin/, 'targetOrigin must be "*" under sandbox="allow-scripts"')
  assert.match(bridgeJs, /event\.source\s*!==\s*parentWindow|event\.source\s*===\s*parentWindow/, 'SDK bridge must validate event.source === parentWindow')
  assert.match(bridgeJs, /phytory:panel-ready/)
  assert.match(bridgeJs, /phytory:panel-init/)
  assert.match(bridgeJs, /phytory:theme-changed/)
  assert.match(bridgeJs, /phytory:stage-presentation/)
  assert.match(bridgeJs, /assetBases/)
  assert.match(bridgeJs, /presentationMode/)
  assert.match(bridgeJs, /Escape/)

  // 6. Confined asset fetches under Origin: null (dataset .glb/.png + workspace .glb/.png/.phytory/scenes/*.json)
  const allowedAssets = [
    {
      path: '/domain-packs/smoke-fixture-pack/datasets/smoke-knowledge/models/sample-cube.glb',
      mime: 'model/gltf-binary',
      bytes: dsGlb,
    },
    {
      path: '/domain-packs/smoke-fixture-pack/datasets/smoke-knowledge/media/preview.png',
      mime: 'image/png',
      bytes: dsPng,
    },
    {
      path: `/domain-packs/smoke-fixture-pack/workspace/${workspaceId}/models/specimen.glb`,
      mime: 'model/gltf-binary',
      bytes: wsGlb,
    },
    {
      path: `/domain-packs/smoke-fixture-pack/workspace/${workspaceId}/media/slice-01.png`,
      mime: 'image/png',
      bytes: wsPng,
    },
    {
      path: `/domain-packs/smoke-fixture-pack/workspace/${workspaceId}/.phytory/scenes/smoke-scene.json`,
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

  // 7. Fail-closed parity checks: traversal, percent-encoded escape, symlinks, unauthorized origin, ledger, non-whitelisted files, undeclared slot, POST
  const rejectedCases = [
    {
      name: 'encoded traversal in dataset',
      path: '/domain-packs/smoke-fixture-pack/datasets/smoke-knowledge/%2e%2e/outside-secret/leak.bin',
      rawUrl: true,
      expectedStatus: 403,
    },
    {
      name: 'encoded traversal in workspace',
      path: `/domain-packs/smoke-fixture-pack/workspace/${workspaceId}/%2e%2e/outside-secret/leak.bin`,
      rawUrl: true,
      expectedStatus: 403,
    },
    {
      name: 'encoded slash escape in workspace',
      path: `/domain-packs/smoke-fixture-pack/workspace/${workspaceId}/media%2f..%2foutside.png`,
      expectedStatus: 403,
    },
    {
      name: 'dataset symlink escape',
      path: '/domain-packs/smoke-fixture-pack/datasets/smoke-knowledge/models/escape.glb',
      expectedStatus: 403,
    },
    {
      name: 'workspace symlink escape',
      path: `/domain-packs/smoke-fixture-pack/workspace/${workspaceId}/media/symlink-escape.png`,
      expectedStatus: 403,
    },
    {
      name: 'unauthorized remote Origin',
      path: `/domain-packs/smoke-fixture-pack/workspace/${workspaceId}/media/slice-01.png`,
      origin: 'https://evil.example',
      expectedStatus: 403,
    },
    {
      name: 'ledger human-records isolation',
      path: `/domain-packs/smoke-fixture-pack/workspace/${workspaceId}/.phytory/human-records/private.json`,
      expectedStatus: 403,
    },
    {
      name: 'non-whitelisted workspace txt',
      path: `/domain-packs/smoke-fixture-pack/workspace/${workspaceId}/notes/secret.txt`,
      expectedStatus: 403,
    },
    {
      name: 'non-whitelisted workspace root json',
      path: `/domain-packs/smoke-fixture-pack/workspace/${workspaceId}/config.json`,
      expectedStatus: 403,
    },
    {
      name: 'non-whitelisted workspace html',
      path: `/domain-packs/smoke-fixture-pack/workspace/${workspaceId}/active.html`,
      expectedStatus: 403,
    },
    {
      name: 'undeclared dataset slot',
      path: '/domain-packs/smoke-fixture-pack/datasets/undeclared-slot/models/sample-cube.glb',
      expectedStatus: 403,
    },
    {
      name: 'non-GET/HEAD method rejected',
      path: `/domain-packs/smoke-fixture-pack/workspace/${workspaceId}/media/slice-01.png`,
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
      assert.equal(typeof parsedError.error, 'string', `${label}: ${tc.name} minimal { error } payload required`)
      assert.ok(parsedError.error.length > 0)
    }
    // Strict Desktop/Web Q9 error envelope parity
    assert.deepEqual(
      JSON.parse(both.desktop.body.toString('utf8')),
      JSON.parse(both.dsh.body.toString('utf8')),
      `Desktop and dsh must emit identical error JSON for ${tc.name}`,
    )

    // HEAD errors must carry identical status/headers and empty body across Desktop and Web
    if (!tc.method || tc.method === 'GET') {
      const bothHead = await fetchBoth(tc.path, {
        method: 'HEAD',
        origin: tc.origin ?? 'null',
        rawUrl: tc.rawUrl === true,
      })
      for (const [label, res] of Object.entries(bothHead)) {
        assert.equal(res.status, tc.expectedStatus, `${label} HEAD: ${tc.name} expected ${tc.expectedStatus}`)
        assert.equal(res.headers['cache-control'], 'no-store', `${label} HEAD: ${tc.name} no-store required`)
        assert.equal(res.headers['x-content-type-options'], 'nosniff', `${label} HEAD: ${tc.name} nosniff required`)
        assert.equal(res.body.length, 0, `${label} HEAD: ${tc.name} must emit empty body`)
      }
    }
  }

  // 8. Disabled pack & safe-mode Desktop/Web Q9 parity (both return 403 + identical JSON on GET + empty body on HEAD)
  await ctrl.setEnabled({ packId: 'smoke-fixture-pack', enabled: false })
  await ctrl.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: false })
  const disabledOverlay = ctrl.getOverlayContribution()
  const disabledDshRuntime = createDomainPackHostRuntime({
    domainExtensions: disabledOverlay.domainExtensions,
    domainPackBindings: disabledOverlay.domainPackBindings,
    disabledDomainPackIds: disabledOverlay.disabledDomainPackIds,
    safeMode: disabledOverlay.safeMode,
  })
  t.after(() => disabledDshRuntime.dispose())
  const { confinedAssetHandler: disabledDshHandler } = disabledDshRuntime.createExtensionsHandlers({
    ctx: mockCtx,
    resolveWorkspaceRootById,
  })
  for (const method of ['GET', 'HEAD']) {
    const dRes = await protocolHandler(new Request('phytory-app://app/domain-packs/smoke-fixture-pack/index.html', {
      method,
      headers: { origin: 'null' },
    }))
    const dBody = Buffer.from(await dRes.arrayBuffer())
    const wRes = await callDshHandler(
      disabledDshHandler,
      mockReq(method, '/domain-packs/smoke-fixture-pack/index.html', { origin: 'null' }),
    )
    assert.equal(dRes.status, 403, `Desktop disabled pack ${method} must return 403`)
    assert.equal(wRes.status, 403, `dsh disabled pack ${method} must return 403`)
    assert.equal(dRes.headers.get('cache-control'), 'no-store')
    assert.equal(wRes.headers['cache-control'], 'no-store')
    assert.equal(dRes.headers.get('x-content-type-options'), 'nosniff')
    assert.equal(wRes.headers['x-content-type-options'], 'nosniff')
    if (method === 'HEAD') {
      assert.equal(dBody.length, 0)
      assert.equal(wRes.body.length, 0)
    } else {
      assert.deepEqual(JSON.parse(dBody.toString('utf8')), { error: 'pack_disabled' })
      assert.deepEqual(JSON.parse(wRes.body.toString('utf8')), { error: 'pack_disabled' })
    }
  }

  await ctrl.setEnabled({ packId: 'smoke-fixture-pack', enabled: true })
  await ctrl.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: true })
  const safeOverlay = ctrl.getOverlayContribution()
  const safeDshRuntime = createDomainPackHostRuntime({
    domainExtensions: safeOverlay.domainExtensions,
    domainPackBindings: safeOverlay.domainPackBindings,
    disabledDomainPackIds: safeOverlay.disabledDomainPackIds,
    safeMode: safeOverlay.safeMode,
  })
  t.after(() => safeDshRuntime.dispose())
  const { confinedAssetHandler: safeDshHandler } = safeDshRuntime.createExtensionsHandlers({
    ctx: mockCtx,
    resolveWorkspaceRootById,
  })
  for (const method of ['GET', 'HEAD']) {
    const dRes = await protocolHandler(new Request('phytory-app://app/domain-packs/smoke-fixture-pack/index.html', {
      method,
      headers: { origin: 'null' },
    }))
    const dBody = Buffer.from(await dRes.arrayBuffer())
    const wRes = await callDshHandler(
      safeDshHandler,
      mockReq(method, '/domain-packs/smoke-fixture-pack/index.html', { origin: 'null' }),
    )
    assert.equal(dRes.status, 403, `Desktop safeMode ${method} must return 403`)
    assert.equal(wRes.status, 403, `dsh safeMode ${method} must return 403`)
    if (method === 'HEAD') {
      assert.equal(dBody.length, 0)
      assert.equal(wRes.body.length, 0)
    } else {
      assert.deepEqual(JSON.parse(dBody.toString('utf8')), { error: 'safe_mode_active' })
      assert.deepEqual(JSON.parse(wRes.body.toString('utf8')), { error: 'safe_mode_active' })
    }
  }
})
