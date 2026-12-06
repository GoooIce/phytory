import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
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
    loopTemplates: [{ id: 'old-loop' }],
    factoryTemplates: [{ id: 'old-factory' }],
    descriptor: {
      loopTemplates: [{ id: 'nested-loop' }],
      factoryTemplates: [{ id: 'nested-factory' }],
      extensions: { 'legacy-pack': { keep: true } },
    },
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
  for (const key of ['loopTemplates', 'factoryTemplates']) {
    assert.equal(Object.hasOwn(normalized, key), false)
    assert.equal(Object.hasOwn(normalized.descriptor, key), false)
  }
  assert.deepEqual(normalized.descriptor.extensions, entry.descriptor.extensions)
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

test('registerExtensionsRoutes mounts ONLY canonical /api/workbench/extensions and /domain-packs (no /api/domain-extensions)', (t) => {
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
    descriptor: {
      id: 'metrics-pack',
      name: 'Metrics Pack',
    },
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
  assert.equal(payload.extensions[0].descriptor.reportPresets.length, 1)
  assert.equal(payload.extensions[0].descriptor.stageActions.length, 1)
  assert.equal(payload.extensions[0].descriptor.stageViews.length, 1)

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
