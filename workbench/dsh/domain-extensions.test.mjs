import assert from 'node:assert/strict'
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  clearRegisteredDomainReportExtensions,
  createDomainExtensionsHandlers,
  getRegisteredDomainReportPresets,
  getRegisteredDomainStageActions,
  getRegisteredDomainStageViews,
  registerDomainExtensions,
} from './domain-extensions.mjs'

function mockReq(method, url, headers = {}) {
  return {
    method,
    url,
    headers: { host: '127.0.0.1:3080', ...headers },
  }
}

test('extension metadata ignores retired templates in both entry and descriptor with one warning', async t => {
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
  const { metadataHandler } = createDomainExtensionsHandlers({ domainExtensions: [entry] })
  const response = await callHandler(metadataHandler, mockReq('GET', '/thoughtdag/api/workbench/extensions'))
  assert.equal(response.status, 200)
  const [normalized] = JSON.parse(response.body.toString('utf8')).extensions
  for (const key of ['loopTemplates', 'factoryTemplates']) {
    assert.equal(Object.hasOwn(normalized, key), false)
    assert.equal(Object.hasOwn(normalized.descriptor, key), false)
  }
  assert.deepEqual(normalized.descriptor.extensions, entry.descriptor.extensions)
  assert.equal(warn.mock.callCount(), 1)
  assert.match(warn.mock.calls[0].arguments.join(' '), /loopTemplates.*factoryTemplates/)
  assert.deepEqual(entry, original)
})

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

test('extensions metadata route returns sanitized entries without leaking extensionBundlePath', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'domain-ext-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const bundle = join(dir, 'example-pack.mjs')
  await writeFile(bundle, 'export const id = "example-pack";\n', 'utf8')

  const { metadataHandler, bundleHandler } = createDomainExtensionsHandlers({
    mountPrefix: '/thoughtdag',
    domainExtensions: [
      {
        id: 'example-pack',
        name: 'Example Pack',
        extensionModuleUrl: '/thoughtdag/domain-packs/example-pack/extension.mjs',
        extensionBundlePath: bundle,
        ledgerRoutes: [{ id: 'example-ledger', labelZh: '示例台账', labelEn: 'Example ledger',
          isolatedPanelUrl: '/domain-packs/example-pack/ledger.html' }],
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

  const metaRes = await callHandler(metadataHandler, mockReq('GET', '/thoughtdag/api/workbench/extensions'))
  assert.equal(metaRes.status, 200)
  const metaJson = JSON.parse(metaRes.body.toString('utf8'))
  assert.deepEqual(metaJson, {
    extensions: [
      {
        id: 'example-pack',
        name: 'Example Pack',
        extensionModuleUrl: '/thoughtdag/domain-packs/example-pack/extension.mjs',
        ledgerRoutes: [{ id: 'example-ledger', labelZh: '示例台账', labelEn: 'Example ledger',
          isolatedPanelUrl: '/domain-packs/example-pack/ledger.html' }],
        presets: ['example-research'],
        protocolPresets: { default: 'example-research' },
      },
    ],
  })
  assert.equal(JSON.stringify(metaJson).includes('extensionBundlePath'), false)
  assert.equal(JSON.stringify(metaJson).includes(dir), false)

  const bundleRes = await callHandler(
    bundleHandler,
    mockReq('GET', '/thoughtdag/domain-packs/example-pack/extension.mjs'),
  )
  assert.equal(bundleRes.status, 200)
  assert.equal(bundleRes.headers['content-type'], 'text/javascript; charset=utf-8')
  assert.equal(bundleRes.headers['cache-control'], 'no-store')
  assert.equal(bundleRes.body.toString('utf8'), 'export const id = "example-pack";\n')
})

test('domain pack bundle route rejects path traversal, invalid packId, symlinks, and missing bundles', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'domain-ext-sec-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const realTarget = join(dir, 'secret.txt')
  const symlinkBundle = join(dir, 'symlink-ext.mjs')
  await writeFile(realTarget, 'secret', 'utf8')
  await symlink(realTarget, symlinkBundle)

  const { bundleHandler } = createDomainExtensionsHandlers({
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

test('registerDomainExtensions mounts metadata and bundle routes on webServer', () => {
  const routes = []
  const ctx = {
    webServer: { register: (route) => { routes.push(route); return () => {} } },
    effect: (fn) => fn(),
  }
  registerDomainExtensions(ctx, { mountPrefix: '/thoughtdag', domainExtensions: [] })
  assert.equal(routes.length, 2)
  assert.deepEqual(routes.map((r) => [r.kind, r.path]), [
    ['exact', '/thoughtdag/api/workbench/extensions'],
    ['prefix', '/thoughtdag/domain-packs'],
  ])
})

test('extensions metadata exposes validated reportPresets and stageActions and registers shared lookup', async (t) => {
  t.after(() => clearRegisteredDomainReportExtensions())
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
    descriptor: {
      id: 'metrics-pack',
      name: 'Metrics Pack',
    },
  }

  const { metadataHandler } = createDomainExtensionsHandlers({
    mountPrefix: '/thoughtdag',
    domainExtensions: [packEntry],
  })
  const res = await callHandler(metadataHandler, mockReq('GET', '/thoughtdag/api/workbench/extensions'))
  assert.equal(res.status, 200)
  const payload = JSON.parse(res.body.toString('utf8'))
  assert.equal(payload.extensions.length, 1)
  assert.equal(payload.extensions[0].reportPresets.length, 1)
  assert.equal(payload.extensions[0].reportPresets[0].id, 'metrics-overview')
  assert.equal(payload.extensions[0].stageActions.length, 1)
  assert.equal(payload.extensions[0].stageActions[0].name, 'metrics-pack:focus_metric')
  assert.equal(payload.extensions[0].descriptor.reportPresets.length, 1)
  assert.equal(payload.extensions[0].descriptor.stageActions.length, 1)

  const ctx = {
    webServer: { register: () => () => {} },
    effect: (fn) => fn(),
  }
  registerDomainExtensions(ctx, { mountPrefix: '/thoughtdag', domainExtensions: [packEntry] })
  assert.equal(getRegisteredDomainReportPresets().length, 1)
  assert.equal(getRegisteredDomainStageActions().length, 1)
  assert.equal(getRegisteredDomainStageActions()[0].name, 'metrics-pack:focus_metric')
})

test('extensions metadata validates and registers ADR-0020 stageViews and preset span/subscribesTo', async (t) => {
  t.after(() => clearRegisteredDomainReportExtensions())
  const packEntry = {
    id: 'linked-pack',
    name: 'Linked Pack',
    reportPresets: [
      {
        id: 'linked-panel',
        title: '联动微面板',
        mode: 'isolated-panel',
        isolatedPanelUrl: '/domain-packs/linked-pack/panel.html',
        span: 'wide',
        stageViewId: 'linked-explore',
        subscribesTo: { sharedFilters: ['cohort'], focusEntity: true, focusEntityKey: 'entity_id' },
      },
    ],
    stageViews: [
      {
        id: 'linked-explore',
        title: '联动探索',
        sharedFilters: [{ key: 'cohort', label: '队列', type: 'multiselect', options: ['A', 'B'] }],
        cards: [{ reportId: 'linked-panel', span: 'wide' }],
      },
      {
        id: 'unsafe-view',
        title: 'Unsafe',
        readOnly: false,
      },
    ],
    descriptor: { id: 'linked-pack', name: 'Linked Pack' },
  }

  const { metadataHandler } = createDomainExtensionsHandlers({
    mountPrefix: '/thoughtdag',
    domainExtensions: [packEntry],
  })
  const res = await callHandler(metadataHandler, mockReq('GET', '/thoughtdag/api/workbench/extensions'))
  assert.equal(res.status, 200)
  const payload = JSON.parse(res.body.toString('utf8'))
  assert.equal(payload.extensions[0].reportPresets[0].span, 'wide')
  assert.equal(payload.extensions[0].reportPresets[0].stageViewId, 'linked-explore')
  assert.equal(payload.extensions[0].stageViews.length, 1)
  assert.equal(payload.extensions[0].stageViews[0].id, 'linked-explore')
  assert.equal(payload.extensions[0].descriptor.stageViews.length, 1)

  const ctx = { webServer: { register: () => () => {} }, effect: (fn) => fn() }
  registerDomainExtensions(ctx, { mountPrefix: '/thoughtdag', domainExtensions: [packEntry] })
  assert.equal(getRegisteredDomainStageViews().length, 1)
  assert.equal(getRegisteredDomainStageViews()[0].id, 'linked-explore')
  assert.equal(getRegisteredDomainStageViews()[0].packId, 'linked-pack')
})
