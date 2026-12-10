import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import { createWorkbenchStateHandler, registerWorkbenchState } from './workbench-state.mjs'

function makeReq(method, path, body, headers = {}) {
  const payload = body === undefined ? [] : [typeof body === 'string' ? Buffer.from(body) : Buffer.from(JSON.stringify(body))]
  const req = Readable.from(payload)
  req.method = method
  req.url = `/thoughtdag/api/workbench/state${path}`
  req.headers = {
    host: '127.0.0.1:3080',
    ...(method !== 'GET' ? { origin: 'http://127.0.0.1:3080' } : {}),
    ...headers,
  }
  return req
}

async function call(handler, req) {
  const res = {
    status: 0,
    headers: {},
    body: null,
    writeHead(status, headers = {}) {
      this.status = status
      this.headers = headers
    },
    end(raw) {
      this.body = raw ? JSON.parse(String(raw)) : null
    },
  }
  await handler(req, res)
  return res
}

const VALID_PNG_BASE64 = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('IHDRstub'),
]).toString('base64')

test('workbench state persists session-associations, workspace-bindings, and role-library atomically with schemaVersion 1', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'wb-state-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const handler = createWorkbenchStateHandler({ stateDir: dir })

  const emptyAssoc = await call(handler, makeReq('GET', '/session-associations'))
  assert.equal(emptyAssoc.status, 200)
  assert.equal(emptyAssoc.body.schemaVersion, 1)
  assert.deepEqual(emptyAssoc.body.associations, [])

  const putAssoc = await call(handler, makeReq('PUT', '/session-associations', {
    associations: [{ projectId: 'p1', projectName: 'Canvas 1', sessionId: 's1', source: 'reference' }],
    projects: [{ id: 'p1', name: 'Canvas 1' }],
  }))
  assert.equal(putAssoc.status, 200)
  assert.equal(putAssoc.body.schemaVersion, 1)
  assert.equal(putAssoc.body.associations.length, 1)

  const diskAssoc = JSON.parse(await readFile(join(dir, 'session-associations.json'), 'utf8'))
  assert.equal(diskAssoc.schemaVersion, 1)
  assert.equal(diskAssoc.associations[0].sessionId, 's1')
  assert.equal((await stat(join(dir, 'session-associations.json'))).mode & 0o777, 0o600)

  const putBind = await call(handler, makeReq('PUT', '/workspace-bindings', {
    bindings: { p1: 'ws-1' },
  }))
  assert.equal(putBind.status, 200)
  assert.deepEqual((await call(handler, makeReq('GET', '/workspace-bindings'))).body, {
    schemaVersion: 1,
    bindings: { p1: 'ws-1' },
  })

  const putRoles = await call(handler, makeReq('PUT', '/role-library', {
    custom: [{ id: 'r1', nameEn: 'Role 1', nameZh: '角色1', prompt: 'p', promptZh: 'p' }],
    hidden: ['skeptic'],
  }))
  assert.equal(putRoles.status, 200)
  assert.deepEqual((await call(handler, makeReq('GET', '/role-library'))).body, {
    schemaVersion: 1,
    custom: [{ id: 'r1', nameEn: 'Role 1', nameZh: '角色1', prompt: 'p', promptZh: 'p' }],
    hidden: ['skeptic'],
  })
})

test('workbench state fails closed with 409 UNSUPPORTED_SCHEMA_VERSION when stored schemaVersion > 1', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'wb-state-ver-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await writeFile(join(dir, 'workspace-bindings.json'), JSON.stringify({ schemaVersion: 2, bindings: {} }), 'utf8')
  const handler = createWorkbenchStateHandler({ stateDir: dir })

  const read = await call(handler, makeReq('GET', '/workspace-bindings'))
  assert.equal(read.status, 409)
  assert.equal(read.body.error, 'UNSUPPORTED_SCHEMA_VERSION')

  const write = await call(handler, makeReq('PUT', '/workspace-bindings', { bindings: { a: 'b' } }))
  assert.equal(write.status, 409)
  assert.equal(write.body.error, 'UNSUPPORTED_SCHEMA_VERSION')
})

test('staging-materials supports md and png create/list/get/delete with strict validation and symlink rejection', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'wb-staging-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const handler = createWorkbenchStateHandler({ stateDir: dir })

  assert.deepEqual((await call(handler, makeReq('GET', '/staging-materials'))).body, {
    schemaVersion: 1,
    items: [],
  })

  const createdMd = await call(handler, makeReq('POST', '/staging-materials', {
    id: 'excerpt-one',
    kind: 'markdown',
    content: '# Excerpt\nMeasured count = 42',
    provenance: { page: 2 },
  }))
  assert.equal(createdMd.status, 201)
  assert.equal(createdMd.body.item.id, 'excerpt-one')
  assert.equal(createdMd.body.item.file, 'excerpt-one.md')

  const createdPng = await call(handler, makeReq('POST', '/staging-materials', {
    id: 'figure-one',
    kind: 'png',
    pngBase64: VALID_PNG_BASE64,
  }))
  assert.equal(createdPng.status, 201)
  assert.equal(createdPng.body.item.file, 'figure-one.png')

  const list = await call(handler, makeReq('GET', '/staging-materials'))
  assert.equal(list.status, 200)
  assert.deepEqual(list.body.items.map((item) => item.id), ['excerpt-one', 'figure-one'])

  const readMd = await call(handler, makeReq('GET', '/staging-materials/excerpt-one'))
  assert.equal(readMd.status, 200)
  assert.equal(readMd.body.content, '# Excerpt\nMeasured count = 42')

  const readPng = await call(handler, makeReq('GET', '/staging-materials/figure-one'))
  assert.equal(readPng.status, 200)
  assert.equal(readPng.body.pngBase64, VALID_PNG_BASE64)

  // Reject bad IDs and invalid PNG magic bytes
  assert.equal((await call(handler, makeReq('POST', '/staging-materials', {
    id: '../escape',
    kind: 'markdown',
    content: 'bad',
  }))).status, 400)
  assert.equal((await call(handler, makeReq('POST', '/staging-materials', {
    id: 'bad-png',
    kind: 'png',
    pngBase64: Buffer.from('not-a-png').toString('base64'),
  }))).status, 400)

  // Reject symlinked material files & bad percent-encoding & stale extension on kind change
  assert.equal((await call(handler, makeReq('GET', '/staging-materials/%E0%A4%A'))).status, 400)
  const replacedPng = await call(handler, makeReq('POST', '/staging-materials', {
    id: 'excerpt-one',
    kind: 'png',
    pngBase64: VALID_PNG_BASE64,
  }))
  assert.equal(replacedPng.status, 201)
  assert.equal((await stat(join(dir, 'staging-materials', 'excerpt-one.md')).catch(e => e.code)), 'ENOENT')
  assert.equal((await call(handler, makeReq('GET', '/staging-materials/excerpt-one'))).body.item.kind, 'png')

  const secret = join(dir, 'secret.md')
  await writeFile(secret, 'secret', 'utf8')
  await symlink(secret, join(dir, 'staging-materials', 'sym-item.md'))
  assert.equal((await call(handler, makeReq('POST', '/staging-materials', {
    id: 'sym-item',
    kind: 'markdown',
    content: 'overwrite attempt',
  }))).status, 403)

  // Reject symlinked staging-materials directory itself
  const symDirRoot = await mkdtemp(join(tmpdir(), 'wb-state-symdir-'))
  t.after(() => rm(symDirRoot, { recursive: true, force: true }))
  const outsideDir = join(symDirRoot, 'outside')
  await (await import('node:fs/promises')).mkdir(outsideDir, { recursive: true })
  await symlink(outsideDir, join(symDirRoot, 'staging-materials'))
  const symDirHandler = createWorkbenchStateHandler({ stateDir: symDirRoot })
  assert.equal((await call(symDirHandler, makeReq('GET', '/staging-materials'))).status, 403)

  const del = await call(handler, makeReq('DELETE', '/staging-materials/excerpt-one'))
  assert.equal(del.status, 200)
  assert.equal(del.body.deleted, true)
  assert.equal((await call(handler, makeReq('GET', '/staging-materials/excerpt-one'))).status, 404)
})

test('workbench state enforces same-origin fence on all endpoints', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'wb-state-fence-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const handler = createWorkbenchStateHandler({ stateDir: dir })

  assert.equal((await call(handler, makeReq('GET', '/session-associations', undefined, { host: 'evil.example' }))).status, 403)
  assert.equal((await call(handler, makeReq('PUT', '/session-associations', { associations: [] }, { origin: '' }))).status, 403)
  assert.equal((await call(handler, makeReq('PUT', '/session-associations', { associations: [] }, { origin: 'http://evil.example' }))).status, 403)
  assert.equal((await call(handler, makeReq('GET', '/session-associations', undefined, { 'sec-fetch-site': 'cross-site' }))).status, 403)
})

test('registerWorkbenchState registers prefix route on webServer', () => {
  const routes = []
  const ctx = {
    webServer: { register: (route) => { routes.push(route); return () => {} } },
    effect: (fn) => fn(),
  }
  registerWorkbenchState(ctx, { mountPrefix: '/thoughtdag' })
  assert.equal(routes.length, 1)
  assert.equal(routes[0].kind, 'prefix')
  assert.equal(routes[0].path, '/thoughtdag/api/workbench/state')
})

test('workspace-onboarding persists defaultWorkspaceId and onboardingDismissed atomically', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'wb-state-onboard-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const handler = createWorkbenchStateHandler({ stateDir: dir })

  const initial = await call(handler, makeReq('GET', '/workspace-onboarding'))
  assert.equal(initial.status, 200)
  assert.deepEqual(initial.body, {
    schemaVersion: 1,
    defaultWorkspaceId: null,
    onboardingDismissed: false,
  })

  const updated = await call(handler, makeReq('PUT', '/workspace-onboarding', {
    defaultWorkspaceId: 'ws-default',
    onboardingDismissed: true,
  }))
  assert.equal(updated.status, 200)
  assert.deepEqual(updated.body, {
    schemaVersion: 1,
    defaultWorkspaceId: 'ws-default',
    onboardingDismissed: true,
  })

  const readBack = await call(handler, makeReq('GET', '/workspace-onboarding'))
  assert.equal(readBack.status, 200)
  assert.deepEqual(readBack.body, updated.body)

  assert.equal((await call(handler, makeReq('PUT', '/workspace-onboarding', { defaultWorkspaceId: 123 }))).status, 400)
  assert.equal((await call(handler, makeReq('PUT', '/workspace-onboarding', { onboardingDismissed: 'yes' }))).status, 400)
})

test('workspace-onboarding PUT succeeds when stateDir does not yet exist under a symlinked parent (e.g. macOS /tmp) while keeping symlink & CSRF fences', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wb-state-symparent-'))
  t.after(() => rm(root, { recursive: true, force: true }))

  const realParent = join(root, 'real-parent')
  const symParent = join(root, 'tmp-alias')
  const { mkdir } = await import('node:fs/promises')
  await mkdir(realParent, { recursive: true })
  await symlink(realParent, symParent)

  // Uncreated stateDir under a symlinked parent directory (reproduces `--state-dir /tmp/phytory-verify-*-state` on macOS)
  const missingStateDir = join(symParent, 'phytory-verify-3089-state')
  const handler = createWorkbenchStateHandler({ stateDir: missingStateDir })

  const browserGet = await call(handler, makeReq('GET', '/workspace-onboarding', undefined, {
    host: '127.0.0.1:3089',
    'sec-fetch-site': 'same-origin',
  }))
  assert.equal(browserGet.status, 200)
  assert.deepEqual(browserGet.body, {
    schemaVersion: 1,
    defaultWorkspaceId: null,
    onboardingDismissed: false,
  })

  const browserPut = await call(handler, makeReq('PUT', '/workspace-onboarding', {
    schemaVersion: 1,
    defaultWorkspaceId: 'ws-alpha',
    onboardingDismissed: true,
  }, {
    host: '127.0.0.1:3089',
    origin: 'http://127.0.0.1:3089',
    'sec-fetch-site': 'same-origin',
  }))
  assert.equal(browserPut.status, 200)
  assert.deepEqual(browserPut.body, {
    schemaVersion: 1,
    defaultWorkspaceId: 'ws-alpha',
    onboardingDismissed: true,
  })

  const persisted = JSON.parse(await readFile(join(realParent, 'phytory-verify-3089-state', 'workspace-onboarding.json'), 'utf8'))
  assert.equal(persisted.defaultWorkspaceId, 'ws-alpha')
  assert.equal(persisted.onboardingDismissed, true)

  // Same-origin browser PUT with Sec-Fetch-Site: same-origin succeeds even if Origin is absent,
  // while cross-site, same-site without Origin, or missing both Origin and Sec-Fetch-Site remain 403.
  const sameOriginNoOrigin = await call(handler, makeReq('PUT', '/workspace-onboarding', {
    schemaVersion: 1,
    defaultWorkspaceId: 'ws-beta',
    onboardingDismissed: true,
  }, {
    host: '127.0.0.1:3089',
    origin: '',
    'sec-fetch-site': 'same-origin',
  }))
  assert.equal(sameOriginNoOrigin.status, 200)
  assert.equal(sameOriginNoOrigin.body.defaultWorkspaceId, 'ws-beta')

  assert.equal((await call(handler, makeReq('PUT', '/workspace-onboarding', {
    schemaVersion: 1,
    defaultWorkspaceId: 'ws-evil',
    onboardingDismissed: true,
  }, {
    host: '127.0.0.1:3089',
    origin: '',
    'sec-fetch-site': 'same-site',
  }))).status, 403)

  assert.equal((await call(handler, makeReq('PUT', '/workspace-onboarding', {
    schemaVersion: 1,
    defaultWorkspaceId: 'ws-evil',
    onboardingDismissed: true,
  }, {
    host: '127.0.0.1:3089',
    origin: 'http://evil.example',
    'sec-fetch-site': 'cross-site',
  }))).status, 403)

  // Symlinked stateDir itself MUST still be rejected with 403
  const symStateDir = join(root, 'sym-state-root')
  await symlink(realParent, symStateDir)
  const symRootHandler = createWorkbenchStateHandler({ stateDir: symStateDir })
  assert.equal((await call(symRootHandler, makeReq('PUT', '/workspace-onboarding', {
    schemaVersion: 1,
    defaultWorkspaceId: 'ws-alpha',
    onboardingDismissed: true,
  }))).status, 403)

  // Symlinked state file INSIDE stateDir MUST still be rejected with 403
  const outsideFile = join(root, 'outside.json')
  await writeFile(outsideFile, '{"schemaVersion":1,"defaultWorkspaceId":null,"onboardingDismissed":false}\n', 'utf8')
  const innerSymDir = join(root, 'inner-sym-state')
  await mkdir(innerSymDir, { recursive: true })
  await symlink(outsideFile, join(innerSymDir, 'workspace-onboarding.json'))
  const innerSymHandler = createWorkbenchStateHandler({ stateDir: innerSymDir })
  assert.equal((await call(innerSymHandler, makeReq('PUT', '/workspace-onboarding', {
    schemaVersion: 1,
    defaultWorkspaceId: 'ws-alpha',
    onboardingDismissed: true,
  }))).status, 403)
})

test('workspace-directory suggests default path, creates or reuses directories safely, and rejects unsafe targets', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wb-state-wsdir-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const homeDir = join(root, 'home')
  const stateDir = join(root, 'state')
  const handler = createWorkbenchStateHandler({ stateDir, homeDir })

  const suggestion = await call(handler, makeReq('GET', '/workspace-directory'))
  assert.equal(suggestion.status, 200)
  assert.equal(suggestion.body.defaultParentDir, join(homeDir, 'Phytory'))
  assert.equal(suggestion.body.defaultName, 'default')
  assert.equal(suggestion.body.suggestedPath, join(homeDir, 'Phytory', 'default'))

  const created = await call(handler, makeReq('POST', '/workspace-directory', {
    parentDir: suggestion.body.defaultParentDir,
    name: 'lab-alpha',
  }))
  assert.equal(created.status, 201)
  assert.equal(created.body.ok, true)
  assert.equal(created.body.existed, false)
  assert.equal(created.body.path, join(homeDir, 'Phytory', 'lab-alpha'))

  const reused = await call(handler, makeReq('POST', '/workspace-directory', {
    path: '~/Phytory/lab-alpha',
  }))
  assert.equal(reused.status, 200)
  assert.equal(reused.body.ok, true)
  assert.equal(reused.body.existed, true)
  assert.equal(reused.body.path, join(homeDir, 'Phytory', 'lab-alpha'))

  // Reject path traversal, filesystem root, and existing file target
  assert.equal((await call(handler, makeReq('POST', '/workspace-directory', { parentDir: homeDir, name: '../escape' }))).status, 400)
  assert.equal((await call(handler, makeReq('POST', '/workspace-directory', { path: '/' }))).status, 400)
  const filePath = join(homeDir, 'Phytory', 'not-a-dir.txt')
  await writeFile(filePath, 'hello', 'utf8')
  assert.equal((await call(handler, makeReq('POST', '/workspace-directory', { path: filePath }))).status, 400)
})
