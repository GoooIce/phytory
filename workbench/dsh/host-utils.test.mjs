import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import { SYMLINK_POLICIES } from '../../packages/workbench-protocols/src/hardened-local-fs.mjs'
import {
  HostRouteError,
  assertSafeTree,
  buildSystemOpenCommand,
  createDualTransportHandlers,
  mountDualTransportRoutes,
  openWithSystemDefault,
  readFetchJsonBody,
  readJsonBody,
  resolveSafeWorkspaceFile,
  resolveWorkspace,
  validateWorkspaceId,
} from './host-utils.mjs'
import * as phytoryStore from './phytory-store.mjs'
import { callNodeHandler, makeFetchReq, makeNodeReq } from './test-host.mjs'

test('buildSystemOpenCommand never invokes cmd on win32 for URLs with shell metacharacters', () => {
  const hostileUrls = [
    'https://example.org/search?a=1&b=2&calc.exe',
    'https://example.org/path|whoami',
    'https://example.org/escape^caret',
    'https://example.org/%COMSPEC%/test',
  ]

  for (const url of hostileUrls) {
    const spec = buildSystemOpenCommand(url, { platform: 'win32', kind: 'url' })
    assert.notEqual(spec.command.toLowerCase(), 'cmd')
    assert.notEqual(spec.command.toLowerCase(), 'cmd.exe')
    assert.equal(spec.command, 'rundll32.exe')
    assert.deepEqual(spec.args, ['url.dll,FileProtocolHandler', url])
    assert.equal(spec.options.shell, false)
  }
})

test('buildSystemOpenCommand uses explorer.exe with shell:false for local paths on win32 and OS defaults elsewhere', () => {
  const winPath = buildSystemOpenCommand('C:\\Users\\demo\\file & note.md', { platform: 'win32', kind: 'path' })
  assert.equal(winPath.command, 'explorer.exe')
  assert.deepEqual(winPath.args, ['C:\\Users\\demo\\file & note.md'])
  assert.equal(winPath.options.shell, false)

  const macUrl = buildSystemOpenCommand('https://example.org/a&b', { platform: 'darwin', kind: 'url' })
  assert.equal(macUrl.command, 'open')
  assert.deepEqual(macUrl.args, ['https://example.org/a&b'])
  assert.equal(macUrl.options.shell, false)

  const linuxPath = buildSystemOpenCommand('/tmp/report.md', { platform: 'linux', kind: 'path' })
  assert.equal(linuxPath.command, 'xdg-open')
  assert.deepEqual(linuxPath.args, ['/tmp/report.md'])
  assert.equal(linuxPath.options.shell, false)
})

test('openWithSystemDefault spawns direct non-shell executable on win32 and rejects control characters', async () => {
  const prevDisable = process.env.PHYTORY_DISABLE_SYSTEM_OPEN
  delete process.env.PHYTORY_DISABLE_SYSTEM_OPEN
  const calls = []
  const fakeSpawn = (cmd, args, opts) => {
    calls.push({ cmd, args, opts })
    const ee = new EventEmitter()
    ee.unref = () => {}
    return ee
  }

  try {
    const hostileUrl = 'https://example.org/run?x=1&y=2|echo^%COMSPEC%'
    const res = await openWithSystemDefault(hostileUrl, {
      platform: 'win32',
      kind: 'url',
      spawnFn: fakeSpawn,
    })
    assert.equal(res.opened, true)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].cmd, 'rundll32.exe')
    assert.deepEqual(calls[0].args, ['url.dll,FileProtocolHandler', hostileUrl])
    assert.equal(calls[0].opts.shell, false)

    const bad = await openWithSystemDefault('https://example.org/bad\ncmd', {
      platform: 'win32',
      kind: 'url',
      spawnFn: fakeSpawn,
    })
    assert.equal(bad.opened, false)
    assert.equal(calls.length, 1)
  } finally {
    if (prevDisable === undefined) delete process.env.PHYTORY_DISABLE_SYSTEM_OPEN
    else process.env.PHYTORY_DISABLE_SYSTEM_OPEN = prevDisable
  }
})

function fakeReq(chunks, headers = {}) {
  const req = Readable.from(chunks)
  req.headers = headers
  return req
}

test('readJsonBody parses valid objects, handles empty bodies, enforces size/schema/allowedFields', async () => {
  assert.deepEqual(await readJsonBody(fakeReq(['{"a":1}'])), { a: 1 })
  assert.deepEqual(await readJsonBody(fakeReq(['   '])), {})

  await assert.rejects(
    readJsonBody(fakeReq(['']), { allowEmpty: false, messages: { invalidJson: 'invalid JSON' } }),
    err => err instanceof HostRouteError && err.status === 400 && err.message === 'invalid JSON',
  )
  await assert.rejects(
    readJsonBody(fakeReq(['{bad'])),
    err => err instanceof HostRouteError && err.status === 400,
  )
  await assert.rejects(
    readJsonBody(fakeReq(['[1,2]'])),
    err => err instanceof HostRouteError && err.status === 400,
  )
  await assert.rejects(
    readJsonBody(fakeReq(['{"a":"123456"}']), 8),
    err => err instanceof HostRouteError && err.status === 413,
  )
  await assert.rejects(
    readJsonBody(fakeReq(['{"a":1}'], { 'content-length': '9999' }), 16),
    err => err instanceof HostRouteError && err.status === 413,
  )
  await assert.rejects(
    readJsonBody(fakeReq(['{"a":1,"b":2}']), { allowedFields: ['a'] }),
    err => err instanceof HostRouteError && err.status === 400 && err.message === 'unknown field',
  )
  assert.deepEqual(await readJsonBody(fakeReq(['{"a":1}']), { allowedFields: ['a'] }), { a: 1 })
})

test('validateWorkspaceId trims valid IDs and rejects empty or traversal characters', () => {
  assert.equal(validateWorkspaceId(' ws-demo '), 'ws-demo')
  for (const bad of ['', '   ', null, 123, 'a/b', 'a\\b', 'a\0b']) {
    assert.throws(
      () => validateWorkspaceId(bad),
      err => err instanceof HostRouteError && err.status === 400,
    )
  }
  assert.throws(
    () => validateWorkspaceId('', { message: 'invalid workspaceId' }),
    err => err instanceof HostRouteError && err.status === 400 && err.message === 'invalid workspaceId',
  )
})

test('resolveWorkspace resolves from ctx.get or ctx.workspaceRegistry and fails with 503/404', () => {
  const ws = { id: 'ws-1', path: '/tmp/ws-1' }
  const map = new Map([['ws-1', ws], ['ws-empty', { id: 'ws-empty', path: '   ' }]])
  assert.equal(resolveWorkspace({ get: k => (k === 'workspaceRegistry' ? map : undefined) }, 'ws-1'), ws)
  assert.equal(resolveWorkspace({ workspaceRegistry: map }, 'ws-1'), ws)

  assert.throws(
    () => resolveWorkspace({}, 'ws-1'),
    err => err instanceof HostRouteError && err.status === 503 && err.message === '工作区注册表不可用',
  )
  assert.throws(
    () => resolveWorkspace({}, 'ws-1', { registryUnavailableMessage: 'workspace registry unavailable' }),
    err => err instanceof HostRouteError && err.status === 503 && err.message === 'workspace registry unavailable',
  )
  assert.throws(
    () => resolveWorkspace({ workspaceRegistry: map }, 'missing'),
    err => err instanceof HostRouteError && err.status === 404 && err.message === '未找到本地工作区：missing',
  )
  assert.throws(
    () => resolveWorkspace({ workspaceRegistry: map }, 'ws-empty', { notFoundMessage: 'workspace not found' }),
    err => err instanceof HostRouteError && err.status === 404 && err.message === 'workspace not found',
  )
})

test('assertSafeTree & JSON body readers reject prototype-pollution keys and cancel oversized Fetch streams with 413', async () => {
  assert.equal(assertSafeTree({ ok: true, nested: [{ a: 1 }] }), true)
  assert.equal(assertSafeTree(JSON.parse('{"__proto__":{"polluted":true}}')), false)
  assert.equal(assertSafeTree(JSON.parse('{"nested":{"constructor":{"x":1}}}')), false)
  assert.equal(assertSafeTree(JSON.parse('{"prototype":1}')), false)
  assert.equal(assertSafeTree({ bad: Number.NaN }), false)

  await assert.rejects(
    readJsonBody(fakeReq(['{"__proto__":{"polluted":true}}'])),
    err => err instanceof HostRouteError && err.status === 400,
  )

  // Streaming Fetch body exceeding maxBytes with no content-length cancels reader immediately
  let cancelCalled = false
  let pulls = 0
  const encoder = new TextEncoder()
  const stream = new ReadableStream({
    pull(controller) {
      pulls += 1
      controller.enqueue(encoder.encode('x'.repeat(128)))
    },
    cancel() {
      cancelCalled = true
    },
  })
  const bigReq = new Request('http://127.0.0.1:3080/api/test', {
    method: 'POST',
    body: stream,
    duplex: 'half',
  })
  await assert.rejects(
    readFetchJsonBody(bigReq, 200),
    err => err instanceof HostRouteError && err.status === 413,
  )
  assert.equal(cancelCalled, true, 'oversized Fetch stream reader must be cancelled')
  assert.ok(pulls <= 3, `reader must stop pulling immediately after cap (got ${pulls} pulls)`)

  const protoReq = makeFetchReq('POST', '/api/test', '{"nested":{"__proto__":{"admin":true}}}')
  await assert.rejects(
    readFetchJsonBody(protoReq, 1024),
    err => err instanceof HostRouteError && err.status === 400,
  )
})

test('createDualTransportHandlers & mountDualTransportRoutes uniformly enforce fence, methods, streaming 413, safe JSON, and dual mounting', async () => {
  const routes = [
    {
      path: '/api/demo/ping',
      methods: ['GET'],
      label: 'demo ping',
      handle: ({ searchParams }) => ({ ok: true, echo: searchParams.get('q') ?? '' }),
    },
    {
      path: '/api/demo/submit',
      methods: ['POST'],
      requestBody: 'buffered',
      label: 'demo submit',
      handle: async ({ readBody }) => ({ ok: true, body: await readBody() }),
    },
  ]

  const { nodeHandler, fetchHandler } = createDualTransportHandlers({
    routes,
    mountPrefix: '/thoughtdag',
    maxBodyBytes: 128,
  })

  // Node transport checks
  assert.equal((await callNodeHandler(nodeHandler, makeNodeReq('GET', '/thoughtdag/api/demo/ping?q=hi'))).status, 200)
  assert.equal((await callNodeHandler(nodeHandler, makeNodeReq('GET', '/api/demo/ping', undefined, { host: 'evil.example' }))).status, 403)
  assert.equal((await callNodeHandler(nodeHandler, makeNodeReq('POST', '/api/demo/submit', { a: 1 }, { origin: '' }))).status, 403)
  assert.equal((await callNodeHandler(nodeHandler, makeNodeReq('POST', '/api/demo/ping', {}))).status, 405)
  assert.equal((await callNodeHandler(nodeHandler, makeNodeReq('GET', '/api/demo/missing'))).status, 404)
  assert.equal((await callNodeHandler(nodeHandler, makeNodeReq('POST', '/api/demo/submit', '{"constructor":{}}'))).status, 400)
  assert.equal((await callNodeHandler(nodeHandler, makeNodeReq('POST', '/api/demo/submit', JSON.stringify({ big: 'a'.repeat(200) })))).status, 413)

  // Fetch transport checks (Host, Sec-Fetch-Site, Origin, method allowlist, safe JSON, streaming 413)
  const okFetch = await fetchHandler(makeFetchReq('GET', '/api/demo/ping?q=ok'))
  assert.equal(okFetch.status, 200)
  assert.equal(okFetch.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await okFetch.json(), { ok: true, echo: 'ok' })

  assert.equal((await fetchHandler(makeFetchReq('GET', 'http://evil.example/api/demo/ping'))).status, 403)
  assert.equal((await fetchHandler(makeFetchReq('GET', '/api/demo/ping', undefined, { 'sec-fetch-site': 'cross-site' }))).status, 403)
  assert.equal((await fetchHandler(makeFetchReq('POST', '/api/demo/submit', { a: 1 }, { origin: 'http://evil.example' }))).status, 403)
  const wrongMethod = await fetchHandler(makeFetchReq('POST', '/api/demo/ping', {}))
  assert.equal(wrongMethod.status, 405)
  assert.equal(wrongMethod.headers.get('allow'), 'GET')
  assert.equal((await fetchHandler(makeFetchReq('POST', '/api/demo/submit', '{"__proto__":{"x":1}}'))).status, 400)
  assert.equal((await fetchHandler(makeFetchReq('POST', '/api/demo/submit', JSON.stringify({ big: 'z'.repeat(200) })))).status, 413)

  // mountDualTransportRoutes registers both connection.fetch and webServer and disposes in reverse
  const fetchRegs = []
  const webRegs = []
  const disposed = []
  const mockCtx = {
    webServer: {
      register(r) {
        webRegs.push(r)
        return () => disposed.push(`web:${r.path}`)
      },
    },
    inject(deps, cb) {
      if (deps.includes('connection')) {
        cb({
          connection: {
            fetch: {
              register(r) {
                fetchRegs.push(r)
                return () => disposed.push(`fetch:${r.path}`)
              },
            },
          },
          effect: fn => fn(),
        })
      }
    },
    effect: fn => fn(),
  }
  const dispose = mountDualTransportRoutes(mockCtx, {
    webServerKind: 'exact',
    routes,
    mountPrefix: '/thoughtdag',
    extraDisposers: [() => disposed.push('extra')],
  })
  assert.deepEqual(fetchRegs.map(r => [r.path, r.methods]), [
    ['/api/demo/ping', ['GET']],
    ['/api/demo/submit', ['POST']],
  ])
  assert.deepEqual(webRegs.map(r => [r.kind, r.path]), [
    ['exact', '/thoughtdag/api/demo/ping'],
    ['exact', '/thoughtdag/api/demo/submit'],
  ])
  dispose()
  assert.deepEqual(disposed, [
    'web:/thoughtdag/api/demo/submit',
    'web:/thoughtdag/api/demo/ping',
    'fetch:/api/demo/submit',
    'fetch:/api/demo/ping',
    'extra',
  ])
})

test('resolveSafeWorkspaceFile defaults to reject-all, permits explicit allow-contained-symlinks, rejects root mounts, and has no colliding phytory-store export', async (t) => {
  assert.equal('resolveSafeWorkspaceFile' in phytoryStore, false, 'phytory-store.mjs must not export colliding resolveSafeWorkspaceFile')

  const base = await mkdtemp(join(tmpdir(), 'host-utils-ws-policy-'))
  t.after(() => rm(base, { recursive: true, force: true }))

  const wsDir = join(base, 'ws')
  const outsideDir = join(base, 'outside')
  await mkdir(join(wsDir, 'notes'), { recursive: true })
  await mkdir(outsideDir, { recursive: true })
  await writeFile(join(wsDir, 'notes', 'real.md'), '# real\n', 'utf8')
  await writeFile(join(outsideDir, 'secret.md'), 'secret\n', 'utf8')
  await symlink(join(wsDir, 'notes', 'real.md'), join(wsDir, 'notes', 'contained.md'))
  await symlink(join(outsideDir, 'secret.md'), join(wsDir, 'notes', 'escape.md'))

  // Regular file succeeds under default reject-all
  const okDefault = await resolveSafeWorkspaceFile(wsDir, 'notes/real.md')
  assert.equal(okDefault.targetReal, await realpath(join(wsDir, 'notes', 'real.md')))

  // Contained symlink rejected under mandatory default reject-all
  await assert.rejects(
    () => resolveSafeWorkspaceFile(wsDir, 'notes/contained.md'),
    (err) => err instanceof HostRouteError && err.status === 403,
  )

  // Contained symlink permitted under explicit opt-in allow-contained-symlinks
  const okContained = await resolveSafeWorkspaceFile(wsDir, 'notes/contained.md', {
    symlinkPolicy: SYMLINK_POLICIES.ALLOW_CONTAINED_SYMLINKS,
  })
  assert.equal(okContained.targetReal, await realpath(join(wsDir, 'notes', 'real.md')))

  // Escaping symlink & filesystem root rejected even under allow-contained-symlinks
  await assert.rejects(
    () => resolveSafeWorkspaceFile(wsDir, 'notes/escape.md', {
      symlinkPolicy: SYMLINK_POLICIES.ALLOW_CONTAINED_SYMLINKS,
    }),
    (err) => err instanceof HostRouteError && err.status === 403,
  )
  await assert.rejects(
    () => resolveSafeWorkspaceFile('/', 'etc/hosts', {
      symlinkPolicy: SYMLINK_POLICIES.ALLOW_CONTAINED_SYMLINKS,
    }),
    (err) => err instanceof HostRouteError && err.status === 403,
  )
})
