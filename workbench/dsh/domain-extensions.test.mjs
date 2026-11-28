import assert from 'node:assert/strict'
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createDomainExtensionsHandlers, registerDomainExtensions } from './domain-extensions.mjs'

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
        ledgerRoutes: ['evidence', 'runs'],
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
        ledgerRoutes: ['evidence', 'runs'],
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
