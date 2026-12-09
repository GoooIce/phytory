import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  CONFINED_ASSET_ROUTE_CONTRACT_VERSION,
  DESKTOP_SIDECAR_STATUSES,
  createDomainPackHostRuntime,
  detectGitWorkspaceSignals,
  publishHostSidecarEndpointUpdate,
  resetHostSidecarBridgeForTest,
  resolvePackBindingsGetter,
  resolveWorkspaceCwd,
} from './domain-pack-runtime.mjs'

function mockReq(method, url, headers = {}) {
  return {
    method,
    url,
    headers: { host: '127.0.0.1:3080', ...headers },
  }
}

async function callHandler(handler, req) {
  const res = {
    status: 0,
    headers: {},
    body: Buffer.alloc(0),
    writeHead(status, headers = {}) {
      this.status = status
      this.headers = headers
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

test('single-pass catalog validation ignores retired templates with one warning without mutating input', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {})
  const entry = {
    id: 'legacy-pack',
    name: 'Legacy Pack',
    loopTemplates: [{ id: 'old-loop' }],
    factoryTemplates: [{ id: 'old-factory' }],
    protocolPresets: { 'legacy.v1': 'legacy-mode' },
  }
  const original = structuredClone(entry)
  const runtime = createDomainPackHostRuntime({ domainExtensions: [entry] })
  t.after(() => runtime.dispose())

  await runtime.loadCatalog()
  const { metadataHandler } = runtime.createExtensionsHandlers()
  const response = await callHandler(metadataHandler, mockReq('GET', '/thoughtdag/api/workbench/extensions'))
  assert.equal(response.status, 200)
  const payload = JSON.parse(response.body.toString('utf8'))
  const [normalized] = payload.extensions
  for (const key of ['loopTemplates', 'factoryTemplates', 'descriptor']) {
    assert.equal(Object.hasOwn(normalized, key), false)
  }
  assert.deepEqual(normalized.protocolPresets, { 'legacy.v1': 'legacy-mode' })
  assert.equal(warn.mock.callCount(), 1)
  assert.match(warn.mock.calls[0].arguments.join(' '), /loopTemplates.*factoryTemplates/)
  assert.deepEqual(entry, original)
})

test('canonical /thoughtdag/api/workbench/extensions serves sanitized extensions, domainModes, quickTasksByPreset, and ?presetId filtering without leaking internal paths', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'domain-runtime-meta-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const bundle = join(dir, 'example-pack.mjs')
  await writeFile(bundle, 'export const id = "example-pack";\n', 'utf8')

  const runtime = createDomainPackHostRuntime({
    mountPrefix: '/thoughtdag',
    domainExtensions: [
      {
        id: 'example-pack',
        name: 'Example Pack',
        extensionModuleUrl: '/thoughtdag/domain-packs/example-pack/extension.mjs',
        extensionBundlePath: bundle,
        ledgerRoutes: [{
          id: 'example-ledger',
          labelZh: '示例台账',
          labelEn: 'Example ledger',
          isolatedPanelUrl: '/domain-packs/example-pack/ledger.html',
        }],
        presets: ['example-research'],
        protocolPresets: { default: 'example-research' },
      },
      {
        id: '../bad-pack',
        name: 'Ignored Bad Pack',
        extensionBundlePath: bundle,
      },
    ],
  })
  t.after(() => runtime.dispose())

  const { metadataHandler, bundleHandler } = runtime.createExtensionsHandlers()
  const metaRes = await callHandler(metadataHandler, mockReq('GET', '/thoughtdag/api/workbench/extensions'))
  assert.equal(metaRes.status, 200)
  const metaJson = JSON.parse(metaRes.body.toString('utf8'))
  assert.deepEqual(metaJson, {
    extensions: [
      {
        id: 'example-pack',
        name: 'Example Pack',
        extensionModuleUrl: '/thoughtdag/domain-packs/example-pack/extension.mjs',
        ledgerRoutes: [{
          id: 'example-ledger',
          labelZh: '示例台账',
          labelEn: 'Example ledger',
          isolatedPanelUrl: '/domain-packs/example-pack/ledger.html',
        }],
        presets: ['example-research'],
        protocolPresets: { default: 'example-research' },
      },
    ],
    domainModes: [],
    quickTasksByPreset: {},
  })
  assert.equal(JSON.stringify(metaJson).includes('extensionBundlePath'), false)
  assert.equal(JSON.stringify(metaJson).includes(dir), false)

  // Query parameter validation: unknown, duplicate, and invalid presetId reject with 400
  const unknownParam = await callHandler(metadataHandler, mockReq('GET', '/thoughtdag/api/workbench/extensions?foo=bar'))
  assert.equal(unknownParam.status, 400)
  const dupParam = await callHandler(metadataHandler, mockReq('GET', '/thoughtdag/api/workbench/extensions?presetId=a&presetId=b'))
  assert.equal(dupParam.status, 400)
  const badPreset = await callHandler(metadataHandler, mockReq('GET', '/thoughtdag/api/workbench/extensions?presetId=../bad'))
  assert.equal(badPreset.status, 400)

  const bundleRes = await callHandler(
    bundleHandler,
    mockReq('GET', '/thoughtdag/domain-packs/example-pack/extension.mjs'),
  )
  assert.equal(bundleRes.status, 200)
  assert.equal(bundleRes.headers['content-type'], 'text/javascript; charset=utf-8')
  assert.equal(bundleRes.headers['cache-control'], 'no-store')
  assert.equal(bundleRes.body.toString('utf8'), 'export const id = "example-pack";\n')
})

test('domain pack bundle route rejects path traversal, invalid packId, symlinks, missing bundles, and cross-site requests', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'domain-runtime-sec-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const realTarget = join(dir, 'secret.txt')
  const symlinkBundle = join(dir, 'symlink-ext.mjs')
  await writeFile(realTarget, 'secret', 'utf8')
  await symlink(realTarget, symlinkBundle)

  const runtime = createDomainPackHostRuntime({
    mountPrefix: '/thoughtdag',
    domainExtensions: [
      {
        id: 'symlink-pack',
        name: 'Symlink Pack',
        extensionModuleUrl: '/thoughtdag/domain-packs/symlink-pack/extension.mjs',
        extensionBundlePath: symlinkBundle,
      },
      {
        id: 'missing-pack',
        name: 'Missing Pack',
        extensionModuleUrl: '/thoughtdag/domain-packs/missing-pack/extension.mjs',
        extensionBundlePath: join(dir, 'does-not-exist.mjs'),
      },
    ],
  })
  t.after(() => runtime.dispose())

  const { bundleHandler } = runtime.createExtensionsHandlers()
  for (const badPath of [
    '/thoughtdag/domain-packs/../etc/extension.mjs',
    '/thoughtdag/domain-packs/Bad_Pack/extension.mjs',
    '/thoughtdag/domain-packs/example/other.mjs',
  ]) {
    const res = await callHandler(bundleHandler, mockReq('GET', badPath))
    assert.ok(res.status === 400 || res.status === 403 || res.status === 404)
  }

  const symlinkRes = await callHandler(
    bundleHandler,
    mockReq('GET', '/thoughtdag/domain-packs/symlink-pack/extension.mjs'),
  )
  assert.equal(symlinkRes.status, 403)

  const missingRes = await callHandler(
    bundleHandler,
    mockReq('GET', '/thoughtdag/domain-packs/missing-pack/extension.mjs'),
  )
  assert.equal(missingRes.status, 404)

  const crossSite = await callHandler(
    bundleHandler,
    mockReq('GET', '/thoughtdag/domain-packs/missing-pack/extension.mjs', { 'sec-fetch-site': 'cross-site' }),
  )
  assert.equal(crossSite.status, 403)
})

test('registerExtensionsRoutes mounts canonical /api/workbench/extensions, /thoughtdag/domain-packs, and /domain-packs (no /api/domain-extensions)', (t) => {
  const routes = []
  const ctx = {
    webServer: { register: (route) => { routes.push(route); return () => {} } },
    effect: (fn) => fn(),
  }
  const runtime = createDomainPackHostRuntime({ mountPrefix: '/thoughtdag', domainExtensions: [] })
  t.after(() => runtime.dispose())

  runtime.registerExtensionsRoutes(ctx)
  assert.deepEqual(routes.map((r) => [r.kind, r.path]), [
    ['exact', '/thoughtdag/api/workbench/extensions'],
    ['prefix', '/thoughtdag/domain-packs'],
    ['prefix', '/domain-packs'],
  ])
})

test('single-pass validation populates reportPresets, stageActions, and ADR-0020 stageViews cleanly per runtime instance without cross-instance leakage', async (t) => {
  const packEntry = {
    id: 'metrics-pack',
    name: 'Metrics Pack',
    reportPresets: [
      {
        id: 'metrics-overview',
        title: '指标总览',
        mode: 'sidecar',
        endpoint: '/reports/metrics',
        filters: [{ key: 'cohort', label: '队列', type: 'text' }],
        span: 'wide',
        stageViewId: 'metrics-view',
        subscribesTo: { sharedFilters: ['cohort'], focusEntity: true, focusEntityKey: 'entity_id' },
      },
      {
        id: 'unsafe-preset',
        title: 'Unsafe',
        mode: 'sidecar',
        endpoint: '/reports/unsafe',
        readOnly: false,
      },
    ],
    stageActions: [
      {
        name: 'metrics-pack:focus_metric',
        description: '聚焦指标',
        readOnly: true,
        parameters: {
          type: 'object',
          properties: { metric: { type: 'string', maxLength: 64 } },
          required: ['metric'],
          additionalProperties: false,
        },
      },
      {
        name: 'wrong-pack:bad_action',
        description: 'Wrong namespace',
        parameters: { type: 'object', properties: {}, additionalProperties: false },
      },
    ],
    stageViews: [
      {
        id: 'metrics-view',
        title: '指标联动视角',
        sharedFilters: [{ key: 'cohort', label: '队列', type: 'multiselect', options: ['A', 'B'] }],
        cards: [{ reportId: 'metrics-overview', span: 'wide' }],
      },
      {
        id: 'unsafe-view',
        title: 'Unsafe',
        readOnly: false,
      },
    ],
  }

  const runtimeA = createDomainPackHostRuntime({ mountPrefix: '/thoughtdag', domainExtensions: [packEntry] })
  const runtimeB = createDomainPackHostRuntime({ mountPrefix: '/thoughtdag', domainExtensions: [] })
  t.after(() => {
    runtimeA.dispose()
    runtimeB.dispose()
  })

  await runtimeA.loadCatalog()
  await runtimeB.loadCatalog()

  // Runtime A exposes validated descriptors & metadata
  const { metadataHandler } = runtimeA.createExtensionsHandlers()
  const res = await callHandler(metadataHandler, mockReq('GET', '/thoughtdag/api/workbench/extensions'))
  assert.equal(res.status, 200)
  const payload = JSON.parse(res.body.toString('utf8'))
  assert.equal(payload.extensions.length, 1)
  assert.equal(payload.extensions[0].reportPresets.length, 1)
  assert.equal(payload.extensions[0].reportPresets[0].span, 'wide')
  assert.equal(payload.extensions[0].reportPresets[0].stageViewId, 'metrics-view')
  assert.equal(payload.extensions[0].stageActions.length, 1)
  assert.equal(payload.extensions[0].stageViews.length, 1)
  assert.equal(Object.hasOwn(payload.extensions[0], 'descriptor'), false)

  assert.equal(runtimeA.getReportPresets().length, 1)
  assert.equal(runtimeA.getStageActions().length, 1)
  assert.equal(runtimeA.getStageActions()[0].name, 'metrics-pack:focus_metric')
  assert.equal(runtimeA.getStageViews().length, 1)
  assert.equal(runtimeA.getStageViews()[0].packId, 'metrics-pack')

  // Runtime B remains completely isolated (ZERO global state leakage!)
  assert.deepEqual(runtimeB.getReportPresets(), [])
  assert.deepEqual(runtimeB.getStageActions(), [])
  assert.deepEqual(runtimeB.getStageViews(), [])
})

test('phytorySidecars Cordis service provides read-only 5-state endpoint retention (retaining baseUrl:null), shallow-copied bindings, and disposable subscriptions', (t) => {
  assert.deepEqual([...DESKTOP_SIDECAR_STATUSES], ['starting', 'ready', 'restarting', 'degraded', 'stopped'])

  const runtime = createDomainPackHostRuntime({
    domainPackBindings: {
      'demo-pack': {
        'core-kb': { path: '/data/core-kb', schemaVersion: '1.0', required: true },
        'opt-kb': { path: '/data/opt-kb', schemaVersion: '2.0', required: false },
      },
    },
  })
  const siblingRuntime = createDomainPackHostRuntime({})
  t.after(() => {
    runtime.dispose()
    siblingRuntime.dispose()
  })

  const provided = new Map()
  const ctx = {
    provide(name, service) {
      provided.set(name, service)
      return () => {
        provided.delete(name)
      }
    },
  }

  runtime.registerPhytorySidecars(ctx)

  const svc = provided.get('phytorySidecars')
  assert.ok(svc, 'expected ctx.provide("phytorySidecars", ...) to register service')
  assert.equal(Object.isFrozen(svc), true)
  assert.equal(svc.getEndpoint('demo-pack'), null)

  // getBindings returns shallow-copied validated slots (mutations cannot poison runtime store)
  const b1 = svc.getBindings('demo-pack')
  assert.deepEqual(b1, {
    'core-kb': { path: '/data/core-kb', schemaVersion: '1.0', required: true },
    'opt-kb': { path: '/data/opt-kb', schemaVersion: '2.0', required: false },
  })
  b1['core-kb'].path = '/tampered'
  b1.injected = { path: '/evil', schemaVersion: null, required: false }
  assert.deepEqual(svc.getBindings('demo-pack'), {
    'core-kb': { path: '/data/core-kb', schemaVersion: '1.0', required: true },
    'opt-kb': { path: '/data/opt-kb', schemaVersion: '2.0', required: false },
  })
  assert.deepEqual(svc.getBindings('unknown-pack'), {})
  // Sibling runtime has zero leakage from this runtime
  assert.deepEqual(siblingRuntime.getBindingsForPack('demo-pack'), {})

  // onChanged only fires for subscribed packId and stops after dispose()
  const seen = []
  const dispose = svc.onChanged('demo-pack', (event) => {
    seen.push(event)
  })

  runtime.updateSidecarEndpoint({ packId: 'other-pack', baseUrl: 'http://127.0.0.1:41111', status: 'ready' })
  assert.equal(seen.length, 0)

  // 5-state lifecycle: starting -> ready -> restarting (baseUrl: null retained!) -> degraded -> stopped
  runtime.updateSidecarEndpoint({ packId: 'demo-pack', baseUrl: null, status: 'starting' })
  const epStarting = svc.getEndpoint('demo-pack')
  assert.equal(epStarting.packId, 'demo-pack')
  assert.equal(epStarting.baseUrl, null)
  assert.equal(epStarting.status, 'starting')
  assert.equal(typeof epStarting.updatedAt, 'string')

  runtime.updateSidecarEndpoint({ packId: 'demo-pack', baseUrl: 'http://127.0.0.1:45001', status: 'ready' })
  assert.equal(svc.getEndpoint('demo-pack').baseUrl, 'http://127.0.0.1:45001')
  assert.equal(svc.getEndpoint('demo-pack').status, 'ready')

  runtime.updateSidecarEndpoint({ packId: 'demo-pack', baseUrl: null, status: 'restarting' })
  const epRestarting = svc.getEndpoint('demo-pack')
  assert.ok(epRestarting, 'baseUrl: null must retain status entry rather than deleting it')
  assert.equal(epRestarting.baseUrl, null)
  assert.equal(epRestarting.status, 'restarting')

  runtime.updateSidecarEndpoint({ packId: 'demo-pack', baseUrl: null, status: 'degraded' })
  assert.equal(svc.getEndpoint('demo-pack').status, 'degraded')
  assert.equal(svc.getEndpoint('demo-pack').baseUrl, null)

  dispose()
  runtime.updateSidecarEndpoint({ packId: 'demo-pack', baseUrl: null, status: 'stopped' })
  assert.equal(svc.getEndpoint('demo-pack').status, 'stopped')
  assert.deepEqual(seen.map((e) => [e.status, e.baseUrl]), [
    ['starting', null],
    ['ready', 'http://127.0.0.1:45001'],
    ['restarting', null],
    ['degraded', null],
  ])
  assert.equal(siblingRuntime.getSidecarEndpoint('demo-pack'), null)
})

test('host-entry.mjs narrow process-level sidecar IPC bridge replays early updates, forwards live 5-state transitions, and isolates unattached runtimes', (t) => {
  resetHostSidecarBridgeForTest()
  t.after(() => resetHostSidecarBridgeForTest())

  // Early IPC update arriving BEFORE runtime attaches
  const earlyAck = publishHostSidecarEndpointUpdate({
    packId: 'ipc-pack',
    baseUrl: null,
    status: 'starting',
  })
  assert.equal(earlyAck.packId, 'ipc-pack')
  assert.equal(earlyAck.baseUrl, null)
  assert.equal(earlyAck.status, 'starting')

  const attachedRuntime = createDomainPackHostRuntime({})
  const isolatedRuntime = createDomainPackHostRuntime({})
  t.after(() => {
    attachedRuntime.dispose()
    isolatedRuntime.dispose()
  })

  const events = []
  attachedRuntime.subscribeSidecarEndpoint('ipc-pack', (rec) => events.push(rec))
  const detach = attachedRuntime.attachHostSidecarBridge()

  // Early update was replayed on attach; isolated runtime stays untouched
  assert.equal(attachedRuntime.getSidecarEndpoint('ipc-pack')?.status, 'starting')
  assert.equal(attachedRuntime.getSidecarEndpoint('ipc-pack')?.baseUrl, null)
  assert.equal(isolatedRuntime.getSidecarEndpoint('ipc-pack'), null)

  // Live IPC updates propagate to attached runtime only
  publishHostSidecarEndpointUpdate({ packId: 'ipc-pack', baseUrl: 'http://127.0.0.1:49001', status: 'ready' })
  publishHostSidecarEndpointUpdate({ packId: 'ipc-pack', baseUrl: null, status: 'restarting' })
  assert.equal(attachedRuntime.getSidecarEndpoint('ipc-pack')?.status, 'restarting')
  assert.equal(attachedRuntime.getSidecarEndpoint('ipc-pack')?.baseUrl, null)
  assert.equal(isolatedRuntime.getSidecarEndpoint('ipc-pack'), null)

  // After detach, further IPC updates do not mutate detached runtime
  detach()
  publishHostSidecarEndpointUpdate({ packId: 'ipc-pack', baseUrl: null, status: 'stopped' })
  assert.equal(attachedRuntime.getSidecarEndpoint('ipc-pack')?.status, 'restarting')
  assert.deepEqual(events.map((e) => [e.status, e.baseUrl]), [
    ['starting', null],
    ['ready', 'http://127.0.0.1:49001'],
    ['restarting', null],
  ])
})

test('canonical shared helpers resolve workspace CWD, detect git signals, and resolve pack bindings in priority order', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'domain-runtime-helpers-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const gitWs = join(root, 'git-ws')
  const plainWs = join(root, 'plain-ws')
  await mkdir(join(gitWs, '.git'), { recursive: true })
  await mkdir(plainWs, { recursive: true })

  assert.deepEqual(detectGitWorkspaceSignals(gitWs), ['git'])
  assert.deepEqual(detectGitWorkspaceSignals(plainWs), [])
  assert.deepEqual(detectGitWorkspaceSignals(null), [])

  const ctx = {
    sessions: {
      get: (id) => (id === 's-1' ? { cwd: gitWs } : undefined),
      list: () => [{ id: 's-list', workingDirectory: plainWs }],
    },
    workspaceRegistry: {
      get: (id) => (id === 'ws-1' ? { id: 'ws-1', path: plainWs } : undefined),
    },
    workingDirectory: { defaultDirectory: root },
  }
  assert.equal(resolveWorkspaceCwd(ctx, { sessionId: 's-1', workspaceId: 'ws-1' }), gitWs)
  assert.equal(resolveWorkspaceCwd(ctx, { sessionId: 's-list' }), plainWs)
  assert.equal(resolveWorkspaceCwd(ctx, { workspaceId: 'ws-1' }), plainWs)
  assert.equal(resolveWorkspaceCwd(ctx, {}), root)
  assert.equal(resolveWorkspaceCwd({}, { defaultCwd: plainWs }), plainWs)
  assert.equal(resolveWorkspaceCwd({}, {}), null)

  const runtime = createDomainPackHostRuntime({
    domainPackBindings: {
      'pack-a': { slot1: { path: '/from-runtime', schemaVersion: '1.0', required: true } },
    },
  })
  t.after(() => runtime.dispose())

  const fromRuntime = resolvePackBindingsGetter({ domainRuntime: runtime })
  assert.equal(fromRuntime('pack-a').slot1.path, '/from-runtime')

  const withOverride = resolvePackBindingsGetter({
    domainRuntime: runtime,
    domainPackBindings: {
      'pack-a': { slot1: { path: '/from-config', schemaVersion: '2.0', required: false } },
    },
  })
  assert.equal(withOverride('pack-a').slot1.path, '/from-config')

  const withFn = resolvePackBindingsGetter({
    domainRuntime: runtime,
    getBindingsForPack: () => ({ slot1: { path: '/from-fn', schemaVersion: null, required: false } }),
  })
  assert.equal(withFn('pack-a').slot1.path, '/from-fn')
})

test('dsh Confined Asset Route matches desktop parity for Origin: null, extended MIME, dataset slots, workspace media/scenes, and fail-closed security guards', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'domain-runtime-confined-'))
  t.after(() => rm(root, { recursive: true, force: true }))

  const packVersionDir = join(root, 'pack-v1')
  await mkdir(join(packVersionDir, 'panel', 'models'), { recursive: true })
  await mkdir(join(packVersionDir, 'panel', 'runtime'), { recursive: true })
  await mkdir(join(packVersionDir, 'panel', 'media'), { recursive: true })

  const glbBytes = Buffer.from([0x67, 0x6c, 0x54, 0x46, 0x02, 0x00, 0x00, 0x00])
  const wasmBytes = Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00])
  const jpgBytes = Buffer.from([0xff, 0xd8, 0xff, 0xd9])
  const webpBytes = Buffer.from('RIFF\x00\x00\x00\x00WEBP', 'binary')
  await writeFile(join(packVersionDir, 'panel', 'index.html'), '<h1>panel</h1>', 'utf8')
  await writeFile(join(packVersionDir, 'panel', 'models', 'mesh.glb'), glbBytes)
  await writeFile(join(packVersionDir, 'panel', 'models', 'mesh.gltf'), '{"asset":{"version":"2.0"}}', 'utf8')
  await writeFile(join(packVersionDir, 'panel', 'models', 'mesh.bin'), Buffer.from([1, 2, 3, 4]))
  await writeFile(join(packVersionDir, 'panel', 'runtime', 'core.wasm'), wasmBytes)
  await writeFile(join(packVersionDir, 'panel', 'media', 'img.jpg'), jpgBytes)
  await writeFile(join(packVersionDir, 'panel', 'media', 'img.jpeg'), jpgBytes)
  await writeFile(join(packVersionDir, 'panel', 'media', 'img.webp'), webpBytes)

  const datasetDir = join(root, 'dataset-atlas')
  await mkdir(join(datasetDir, 'meshes'), { recursive: true })
  await writeFile(join(datasetDir, 'meshes', 'part.glb'), glbBytes)
  await writeFile(join(datasetDir, 'evil.html'), '<script>alert(1)</script>', 'utf8')

  const wsDir = join(root, 'ws-case-02')
  await mkdir(join(wsDir, 'media'), { recursive: true })
  await mkdir(join(wsDir, '.phytory', 'scenes'), { recursive: true })
  await mkdir(join(wsDir, '.phytory', 'human-records'), { recursive: true })
  await mkdir(join(wsDir, '.phytory', 'human-decisions'), { recursive: true })
  await writeFile(join(wsDir, 'media', 'frame.webp'), webpBytes)
  await writeFile(join(wsDir, '.phytory', 'scenes', 'scene-a.json'), '{"layers":["a"]}\n', 'utf8')
  await writeFile(join(wsDir, '.phytory', 'scenes', 'oversized.json'), Buffer.alloc(4 * 1024 * 1024 + 32, 0x20))
  await writeFile(join(wsDir, '.phytory', 'human-records', 'rec.json'), '{"restricted":true}\n', 'utf8')
  await writeFile(join(wsDir, '.phytory', 'human-decisions', 'dec.json'), '{"restricted":true}\n', 'utf8')
  await writeFile(join(wsDir, 'config.json'), '{"secret":"no"}\n', 'utf8')
  await writeFile(join(wsDir, '.env'), 'SECRET=1\n', 'utf8')

  const outsideSecret = join(root, 'outside.glb')
  await writeFile(outsideSecret, glbBytes)
  await symlink(outsideSecret, join(packVersionDir, 'panel', 'models', 'escape.glb'))
  await symlink(outsideSecret, join(datasetDir, 'meshes', 'escape.glb'))
  await symlink(outsideSecret, join(wsDir, 'media', 'escape.glb'))

  const ctx = {
    workspaceRegistry: {
      get: (id) => (id === 'ws-case-02' ? { id: 'ws-case-02', path: wsDir } : undefined),
    },
  }

  const runtime = createDomainPackHostRuntime({
    mountPrefix: '/thoughtdag',
    domainExtensions: [
      {
        id: 'viewer-pack',
        name: 'Viewer Pack',
        packVersionDir,
        dataRequirements: [{ id: 'mesh-atlas', required: true }],
      },
    ],
    domainPackBindings: {
      'viewer-pack': {
        'mesh-atlas': { path: datasetDir, schemaVersion: '1.0', required: true },
        'undeclared-slot': { path: datasetDir, schemaVersion: null, required: false },
      },
    },
  })
  t.after(() => runtime.dispose())
  runtime.bindContext(ctx)

  const { confinedAssetHandler } = runtime.createExtensionsHandlers()
  assert.equal(typeof confinedAssetHandler, 'function')

  // 1. Opaque-origin sandboxed iframe requests (`Origin: null` + `Sec-Fetch-Site: cross-site`)
  const opaqueHeaders = { origin: 'null', 'sec-fetch-site': 'cross-site' }
  const expectedPanelAssets = [
    ['models/mesh.glb', 'model/gltf-binary'],
    ['models/mesh.gltf', 'model/gltf+json'],
    ['models/mesh.bin', 'application/octet-stream'],
    ['runtime/core.wasm', 'application/wasm'],
    ['media/img.jpg', 'image/jpeg'],
    ['media/img.jpeg', 'image/jpeg'],
    ['media/img.webp', 'image/webp'],
  ]
  for (const [relPath, expectedMime] of expectedPanelAssets) {
    const res = await callHandler(
      confinedAssetHandler,
      mockReq('GET', `/domain-packs/viewer-pack/${relPath}`, opaqueHeaders),
    )
    assert.equal(res.status, 200, `Expected 200 for ${relPath}`)
    assert.equal(res.headers['content-type'], expectedMime)
    assert.equal(res.headers['access-control-allow-origin'], '*')
    assert.equal(res.headers['x-content-type-options'], 'nosniff')
    assert.equal(res.headers['cache-control'], 'no-store')
    assert.equal(Object.hasOwn(res.headers, 'content-security-policy'), false)
  }

  // HEAD request returns content-length with empty body
  const headRes = await callHandler(
    confinedAssetHandler,
    mockReq('HEAD', '/domain-packs/viewer-pack/models/mesh.glb', opaqueHeaders),
  )
  assert.equal(headRes.status, 200)
  assert.equal(headRes.headers['content-length'], String(glbBytes.length))
  assert.equal(headRes.body.length, 0)

  // 2. Validated dataset slot with sandbox CSP
  const dsRes = await callHandler(
    confinedAssetHandler,
    mockReq('GET', '/domain-packs/viewer-pack/datasets/mesh-atlas/meshes/part.glb', opaqueHeaders),
  )
  assert.equal(dsRes.status, 200)
  assert.equal(dsRes.headers['content-type'], 'model/gltf-binary')
  assert.equal(dsRes.headers['access-control-allow-origin'], '*')
  assert.equal(dsRes.headers['content-security-policy'], "default-src 'none'; sandbox")
  assert.deepEqual(dsRes.body, glbBytes)

  // 3. Workspace whitelisted media & confined `.phytory/scenes/*.json` with sandbox CSP
  const wsMedia = await callHandler(
    confinedAssetHandler,
    mockReq('GET', '/domain-packs/viewer-pack/workspace/ws-case-02/media/frame.webp', opaqueHeaders),
  )
  assert.equal(wsMedia.status, 200)
  assert.equal(wsMedia.headers['content-type'], 'image/webp')
  assert.equal(wsMedia.headers['content-security-policy'], "default-src 'none'; sandbox")

  const wsScene = await callHandler(
    confinedAssetHandler,
    mockReq('GET', '/domain-packs/viewer-pack/workspace/ws-case-02/.phytory/scenes/scene-a.json', opaqueHeaders),
  )
  assert.equal(wsScene.status, 200)
  assert.equal(wsScene.headers['content-type'], 'application/json; charset=utf-8')
  assert.equal(wsScene.headers['content-security-policy'], "default-src 'none'; sandbox")
  assert.deepEqual(JSON.parse(wsScene.body.toString('utf8')), { layers: ['a'] })

  // Oversized scene JSON (> 4 MiB) -> 413
  const hugeScene = await callHandler(
    confinedAssetHandler,
    mockReq('GET', '/domain-packs/viewer-pack/workspace/ws-case-02/.phytory/scenes/oversized.json', opaqueHeaders),
  )
  assert.equal(hugeScene.status, 413)

  // 4. Non-GET/HEAD -> 405
  for (const method of ['POST', 'PUT', 'DELETE']) {
    const res = await callHandler(
      confinedAssetHandler,
      mockReq(method, '/domain-packs/viewer-pack/index.html', opaqueHeaders),
    )
    assert.equal(res.status, 405)
    assert.equal(res.headers.allow, 'GET, HEAD')
  }

  // 5. Remote third-party Origin, third-party Referer, or untrusted Host -> 403
  assert.equal(
    (await callHandler(
      confinedAssetHandler,
      mockReq('GET', '/domain-packs/viewer-pack/models/mesh.glb', { origin: 'https://evil.example' }),
    )).status,
    403,
  )
  assert.equal(
    (await callHandler(
      confinedAssetHandler,
      mockReq('GET', '/domain-packs/viewer-pack/models/mesh.glb', { referer: 'https://evil.example/leak' }),
    )).status,
    403,
  )
  assert.equal(
    (await callHandler(
      confinedAssetHandler,
      mockReq('GET', '/domain-packs/viewer-pack/models/mesh.glb', { host: 'evil.example:3080' }),
    )).status,
    403,
  )

  // 6. Security rejections: symlinks, traversal (`..` / `%2e%2e` / `\`), undeclared/unverified slots, ledgers, non-whitelisted files
  const rejectedCases = [
    ['/domain-packs/viewer-pack/models/escape.glb', 403],
    ['/domain-packs/viewer-pack/datasets/mesh-atlas/meshes/escape.glb', 403],
    ['/domain-packs/viewer-pack/workspace/ws-case-02/media/escape.glb', 403],
    ['/domain-packs/viewer-pack/datasets/undeclared-slot/meshes/part.glb', 403],
    ['/domain-packs/viewer-pack/datasets/unbound-slot/meshes/part.glb', 403],
    ['/domain-packs/viewer-pack/datasets/mesh-atlas/evil.html', 403],
    ['/domain-packs/viewer-pack/workspace/ws-case-02/.phytory/human-records/rec.json', 403],
    ['/domain-packs/viewer-pack/workspace/ws-case-02/.phytory/human-decisions/dec.json', 403],
    ['/domain-packs/viewer-pack/workspace/ws-case-02/config.json', 403],
    ['/domain-packs/viewer-pack/workspace/ws-case-02/.env', 403],
    ['/domain-packs/viewer-pack/../manifest.json', 403],
    ['/domain-packs/viewer-pack/%2e%2e/manifest.json', 403],
    ['/domain-packs/viewer-pack/models/%2e%2e/index.html', 403],
    ['/domain-packs/viewer-pack/models\\mesh.glb', 403],
    ['/domain-packs/viewer-pack/workspace/unknown-ws/media/frame.webp', 404],
    ['/domain-packs/missing-pack/index.html', 404],
  ]
  for (const [badPath, expectedStatus] of rejectedCases) {
    const res = await callHandler(
      confinedAssetHandler,
      mockReq('GET', badPath, opaqueHeaders),
    )
    assert.equal(res.status, expectedStatus, `Expected ${expectedStatus} for ${badPath}, got ${res.status}`)
  }
})

test('confinedAssetHandler fails closed on datasets when declaredDatasetSlots/dataRequirements are omitted or empty', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-confined-failclosed-'))
  t.after(() => rm(root, { recursive: true, force: true }))

  const packVersionDir = join(root, 'pack')
  const datasetDir = join(root, 'dataset')
  await mkdir(join(packVersionDir, 'panel'), { recursive: true })
  await mkdir(join(datasetDir, 'meshes'), { recursive: true })
  await writeFile(join(packVersionDir, 'panel', 'index.html'), '<h1>ok</h1>', 'utf8')
  await writeFile(join(datasetDir, 'meshes', 'part.glb'), Buffer.from([0x67, 0x6c, 0x54, 0x46]))

  const runtime = createDomainPackHostRuntime({
    domainExtensions: [
      {
        id: 'legacy-pack',
        name: 'Legacy Pack Without Declared Slots',
        packVersionDir,
      },
      {
        id: 'empty-pack',
        name: 'Pack With Empty Declared Slots',
        packVersionDir,
        declaredDatasetSlots: [],
      },
      {
        id: 'explicit-pack',
        name: 'Pack With Declared Slots Array',
        packVersionDir,
        declaredDatasetSlots: ['mesh-atlas'],
      },
    ],
    domainPackBindings: {
      'legacy-pack': {
        'leaked-slot': { path: datasetDir, schemaVersion: '1.0', required: false },
      },
      'empty-pack': {
        'leaked-slot': { path: datasetDir, schemaVersion: '1.0', required: false },
      },
      'explicit-pack': {
        'mesh-atlas': { path: datasetDir, schemaVersion: '1.0', required: true },
        'leaked-slot': { path: datasetDir, schemaVersion: '1.0', required: false },
      },
    },
  })
  t.after(() => runtime.dispose())

  const { confinedAssetHandler } = runtime.createExtensionsHandlers()
  const opaqueHeaders = { origin: 'null', 'sec-fetch-site': 'cross-site' }

  const legacyRes = await callHandler(
    confinedAssetHandler,
    mockReq('GET', '/domain-packs/legacy-pack/datasets/leaked-slot/meshes/part.glb', opaqueHeaders),
  )
  assert.equal(legacyRes.status, 403, 'Pack omitting declaredDatasetSlots/dataRequirements must fail closed')

  const emptyRes = await callHandler(
    confinedAssetHandler,
    mockReq('GET', '/domain-packs/empty-pack/datasets/leaked-slot/meshes/part.glb', opaqueHeaders),
  )
  assert.equal(emptyRes.status, 403, 'Pack with empty declaredDatasetSlots must reject bound dataset slot')

  const allowedRes = await callHandler(
    confinedAssetHandler,
    mockReq('GET', '/domain-packs/explicit-pack/datasets/mesh-atlas/meshes/part.glb', opaqueHeaders),
  )
  assert.equal(allowedRes.status, 200, 'Pack with declaredDatasetSlots allows explicitly declared slot')

  const rejectedRes = await callHandler(
    confinedAssetHandler,
    mockReq('GET', '/domain-packs/explicit-pack/datasets/leaked-slot/meshes/part.glb', opaqueHeaders),
  )
  assert.equal(rejectedRes.status, 403, 'Pack with declaredDatasetSlots rejects undeclared bound slot')
})

test('GET /thoughtdag/api/workbench/extensions exposes missingDatasetSlots for unbound required slots and clears them when bound (#F4)', async (t) => {
  let activeBindings = {}
  const runtime = createDomainPackHostRuntime({
    mountPrefix: '/thoughtdag',
    getBindingsForPack: (packId) => (packId === 'atlas-pack' ? activeBindings : {}),
    domainExtensions: [
      {
        id: 'atlas-pack',
        name: 'Atlas Pack',
        dataRequirements: [{ id: 'core-atlas', required: true }],
        ledgerRoutes: [{
          id: 'atlas-panel',
          labelZh: '图谱面板',
          labelEn: 'Atlas Panel',
          isolatedPanelUrl: '/domain-packs/atlas-pack/index.html',
        }],
        reportPresets: [{
          id: 'atlas-stage-card',
          title: '图谱面板',
          mode: 'isolated-panel',
          panelId: 'atlas-panel',
          isolatedPanelUrl: '/domain-packs/atlas-pack/index.html',
          datasetRequirements: ['core-atlas'],
          readOnly: true,
        }],
      },
      {
        id: 'optional-pack',
        name: 'Optional Pack',
        dataRequirements: [{ id: 'optional-ref', required: false }],
        ledgerRoutes: [{
          id: 'optional-panel',
          labelZh: '可选面板',
          labelEn: 'Optional Panel',
          isolatedPanelUrl: '/domain-packs/optional-pack/index.html',
        }],
      },
    ],
  })
  t.after(() => runtime.dispose())

  const { metadataHandler } = runtime.createExtensionsHandlers()
  const unboundRes = await callHandler(metadataHandler, mockReq('GET', '/thoughtdag/api/workbench/extensions'))
  assert.equal(unboundRes.status, 200)
  const unboundJson = JSON.parse(unboundRes.body.toString('utf8'))
  const unboundAtlas = unboundJson.extensions.find((e) => e.id === 'atlas-pack')
  const unboundOptional = unboundJson.extensions.find((e) => e.id === 'optional-pack')
  assert.deepEqual(unboundAtlas.requiredDatasetSlots, ['core-atlas'])
  assert.deepEqual(unboundAtlas.missingDatasetSlots, ['core-atlas'])
  assert.equal(unboundAtlas.boundDatasetSlots, undefined)
  assert.equal(unboundOptional.missingDatasetSlots, undefined)
  assert.equal(unboundOptional.requiredDatasetSlots, undefined)

  // Once required dataset slot is bound, missingDatasetSlots disappears and boundDatasetSlots is populated
  activeBindings = { 'core-atlas': { path: '/tmp/atlas', schemaVersion: '1.0', required: true } }
  const boundRes = await callHandler(metadataHandler, mockReq('GET', '/thoughtdag/api/workbench/extensions'))
  assert.equal(boundRes.status, 200)
  const boundJson = JSON.parse(boundRes.body.toString('utf8'))
  const boundAtlas = boundJson.extensions.find((e) => e.id === 'atlas-pack')
  assert.deepEqual(boundAtlas.requiredDatasetSlots, ['core-atlas'])
  assert.deepEqual(boundAtlas.boundDatasetSlots, ['core-atlas'])
  assert.equal(boundAtlas.missingDatasetSlots, undefined)
})

test('confinedAssetHandler enforces Q9 parity: 403 on safeMode and disabled packs, empty HEAD error bodies, and exported contract version', async (t) => {
  assert.equal(typeof CONFINED_ASSET_ROUTE_CONTRACT_VERSION, 'string')
  assert.ok(CONFINED_ASSET_ROUTE_CONTRACT_VERSION.length > 0)

  const root = await mkdtemp(join(tmpdir(), 'dsh-confined-q9-'))
  t.after(() => rm(root, { recursive: true, force: true }))

  const packVersionDir = join(root, 'pack')
  await mkdir(join(packVersionDir, 'panel'), { recursive: true })
  await writeFile(join(packVersionDir, 'panel', 'index.html'), '<h1>ok</h1>', 'utf8')

  const runtime = createDomainPackHostRuntime({
    disabledDomainPackIds: ['config-disabled-pack'],
    domainExtensions: [
      { id: 'active-pack', name: 'Active', packVersionDir },
      { id: 'enabled-false-pack', name: 'Disabled Flag', enabled: false, packVersionDir },
      { id: 'disabled-true-pack', name: 'Disabled Prop', disabled: true, packVersionDir },
      { id: 'incompat-pack', name: 'Incompat', status: 'incompatible_disabled', packVersionDir },
    ],
  })
  t.after(() => runtime.dispose())

  const { metadataHandler, confinedAssetHandler } = runtime.createExtensionsHandlers()
  const opaqueHeaders = { origin: 'null', 'sec-fetch-site': 'cross-site' }

  // Disabled entries are never exposed in public extensions metadata
  const metaRes = await callHandler(metadataHandler, mockReq('GET', '/thoughtdag/api/workbench/extensions'))
  assert.equal(metaRes.status, 200)
  const metaJson = JSON.parse(metaRes.body.toString('utf8'))
  assert.deepEqual(metaJson.extensions.map((e) => e.id), ['active-pack'])

  // Active pack serves 200
  const okRes = await callHandler(confinedAssetHandler, mockReq('GET', '/domain-packs/active-pack/index.html', opaqueHeaders))
  assert.equal(okRes.status, 200)

  // Every disabled pack variant returns 403 with JSON { error } on GET and empty body on HEAD
  for (const packId of ['config-disabled-pack', 'enabled-false-pack', 'disabled-true-pack', 'incompat-pack']) {
    const getRes = await callHandler(
      confinedAssetHandler,
      mockReq('GET', `/domain-packs/${packId}/index.html`, opaqueHeaders),
    )
    assert.equal(getRes.status, 403, `Expected 403 on GET for ${packId}`)
    assert.equal(getRes.headers['content-type'], 'application/json; charset=utf-8')
    assert.equal(getRes.headers['cache-control'], 'no-store')
    assert.equal(getRes.headers['x-content-type-options'], 'nosniff')
    assert.deepEqual(JSON.parse(getRes.body.toString('utf8')), { error: 'pack_disabled' })

    const headRes = await callHandler(
      confinedAssetHandler,
      mockReq('HEAD', `/domain-packs/${packId}/index.html`, opaqueHeaders),
    )
    assert.equal(headRes.status, 403, `Expected 403 on HEAD for ${packId}`)
    assert.equal(headRes.headers['cache-control'], 'no-store')
    assert.equal(headRes.headers['x-content-type-options'], 'nosniff')
    assert.equal(headRes.body.length, 0)
  }

  // HEAD on untrusted Host also returns empty body with no-store + nosniff
  const badHostHead = await callHandler(
    confinedAssetHandler,
    mockReq('HEAD', '/domain-packs/active-pack/index.html', { host: 'evil.example:3080' }),
  )
  assert.equal(badHostHead.status, 403)
  assert.equal(badHostHead.headers['cache-control'], 'no-store')
  assert.equal(badHostHead.headers['x-content-type-options'], 'nosniff')
  assert.equal(badHostHead.body.length, 0)

  // Safe mode rejects active packs with 403 (GET JSON error, HEAD empty body)
  const safeRuntime = createDomainPackHostRuntime({
    safeMode: true,
    domainExtensions: [{ id: 'active-pack', name: 'Active', packVersionDir }],
  })
  t.after(() => safeRuntime.dispose())
  const { confinedAssetHandler: safeHandler } = safeRuntime.createExtensionsHandlers()

  const safeGet = await callHandler(safeHandler, mockReq('GET', '/domain-packs/active-pack/index.html', opaqueHeaders))
  assert.equal(safeGet.status, 403)
  assert.equal(safeGet.headers['content-type'], 'application/json; charset=utf-8')
  assert.equal(safeGet.headers['cache-control'], 'no-store')
  assert.equal(safeGet.headers['x-content-type-options'], 'nosniff')
  assert.deepEqual(JSON.parse(safeGet.body.toString('utf8')), { error: 'safe_mode_active' })

  const safeHead = await callHandler(safeHandler, mockReq('HEAD', '/domain-packs/active-pack/index.html', opaqueHeaders))
  assert.equal(safeHead.status, 403)
  assert.equal(safeHead.body.length, 0)
})
