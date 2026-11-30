import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import http from 'node:http'
import { Readable } from 'node:stream'
import { mkdtemp, readFile, writeFile, stat, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createSharedCanvasesHandler, registerSharedCanvases, SHARED_CANVASES_PATH, SHARED_CANVASES_WRITE_PATH } from './shared-canvases.mjs'

const catalog = 'thoughtdag:projects'
const project = id => `thoughtdag:project:${id}`
const values = (name = 'one') => ({
  [catalog]: { activeId: 'a', projects: [{ id: 'a', name, future: { retained: true } }], extra: ['keep'] },
  [project('a')]: { version: 1, state: { nodes: [{ id: 'n', data: { evidence: { payload: [1, 2] }, future: 'keep' } }], edges: [] }, other: true },
})
const request = (method = 'GET', body) => new Request('http://localhost' + (method === 'POST' ? SHARED_CANVASES_WRITE_PATH : SHARED_CANVASES_PATH), { method, ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }) })
async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'shared-canvases-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const file = join(root, 'nested', 'workbench.json')
  return { file, handler: createSharedCanvasesHandler({ file }) }
}
async function payload(handler, method = 'GET', body) {
  const response = await handler(request(method, body))
  return { status: response.status, body: await response.json() }
}

// Test-only node:http adapter for the dsh carrier contract. Keep the registered
// handlers real: they own request limits, persistence, revisions and conflicts.
async function bridge(req, res, carrier, peer) {
  const url = new URL(req.url, 'http://localhost')
  const method = req.method
  const streaming = carrier.requestBodyMode({ method, url }) === 'streaming'
  const init = { method, headers: req.headers }
  if (streaming) {
    init.body = Readable.toWeb(req)
    init.duplex = 'half'
  } else {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    if (chunks.length) init.body = Buffer.concat(chunks)
  }
  const response = await carrier.fetch(new Request(url, init), peer)
  const unread = streaming && !req.readableEnded
  res.writeHead(response.status, {
    ...Object.fromEntries(response.headers),
    ...(unread ? { connection: 'close' } : {}),
  })
  res.end(Buffer.from(await response.arrayBuffer()), () => {
    if (unread) req.destroy()
  })
}

test('conditional reads omit unchanged graphs and resume after a commit', async t => {
  const { handler } = await setup(t)
  const initial = await handler(request())
  const etag = initial.headers.get('etag')
  assert.equal(etag, '"canvas-r0"')
  const conditional = () => new Request('http://localhost' + SHARED_CANVASES_PATH, { headers: { 'if-none-match': etag } })
  const same = await handler(conditional())
  assert.equal(same.status, 304)
  assert.equal(await same.text(), '')
  assert.equal((await payload(handler, 'POST', { baseRevision: 0, values: values() })).status, 200)
  const changed = await handler(conditional())
  assert.equal(changed.status, 200)
  assert.equal(changed.headers.get('etag'), '"canvas-r1"')
  assert.deepEqual((await changed.json()).values, values())
})

test('concurrent handlers serialize CAS; conflict, replay, restart and unchanged writes', async t => {
  const { file, handler } = await setup(t)
  const second = createSharedCanvasesHandler({ file })
  assert.deepEqual(await payload(handler), { status: 200, body: { enabled: true, revision: 0, values: {} } })
  const [a, b] = await Promise.all([
    payload(handler, 'POST', { baseRevision: 0, values: values('first') }),
    payload(second, 'POST', { baseRevision: 0, values: values('second') }),
  ])
  const success = [a, b].find(result => result.status === 200)
  const conflict = [a, b].find(result => result.status === 409)
  assert.ok(success && conflict)
  assert.equal(success.body.revision, 1)
  assert.deepEqual(conflict.body, { error: 'CANVAS_REVISION_CONFLICT', snapshot: success.body })
  assert.deepEqual(await payload(second, 'POST', { baseRevision: 0, values: success.body.values }), success)
  assert.deepEqual(await payload(second, 'POST', { baseRevision: 1, values: success.body.values }), success)
  const updated = await payload(second, 'POST', { baseRevision: 1, values: values('next') })
  assert.deepEqual(updated, { status: 200, body: { enabled: true, revision: 2, values: values('next') } })
  assert.deepEqual(await payload(createSharedCanvasesHandler({ file })), updated)
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { schemaVersion: 1, revision: 2, values: values('next') })
  assert.equal((await stat(file)).mode & 0o777, 0o600)
  assert.equal((await stat(`${file}.lock.sqlite`)).mode & 0o777, 0o600)
})

test('separate processes competing from the same revision produce one commit and one conflict', { timeout: 15000 }, async t => {
  const { file, handler } = await setup(t)
  const seed = await payload(handler, 'POST', { baseRevision: 0, values: values('seed') })
  assert.equal(seed.status, 200)
  const childSource = `
    import { createSharedCanvasesHandler } from ${JSON.stringify(new URL('./shared-canvases.mjs', import.meta.url).href)}
    const handler = createSharedCanvasesHandler({ file: process.argv[1] })
    const initial = await handler(new Request('http://local/'))
    process.send({ type: 'ready', snapshot: await initial.json() })
    process.once('message', async message => {
      await new Promise(resolve => process.send({ type: 'started' }, resolve))
      const response = await handler(new Request('http://local/', { method: 'POST', body: JSON.stringify(message) }))
      process.send({ type: 'result', status: response.status, body: await response.json() }, () => process.disconnect())
    })
  `
  function writer() {
    const child = spawn(process.execPath, ['--input-type=module', '-e', childSource, file], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] })
    t.after(() => { if (child.exitCode === null) child.kill() })
    let resolveReady, resolveStarted, resolveResult, rejectResult
    const ready = new Promise((resolve, reject) => {
      resolveReady = resolve
      child.once('error', reject)
    })
    const started = new Promise(resolve => { resolveStarted = resolve })
    const result = new Promise((resolve, reject) => { resolveResult = resolve; rejectResult = reject })
    child.on('message', message => {
      if (message.type === 'ready') resolveReady(message.snapshot)
      else if (message.type === 'started') resolveStarted()
      else if (message.type === 'result') resolveResult(message)
    })
    child.once('exit', code => { if (code !== 0) rejectResult(new Error(`writer exited: ${code}`)) })
    return { child, ready, started, result }
  }
  const a = writer()
  const b = writer()
  assert.deepEqual(await Promise.all([a.ready, b.ready]), [seed.body, seed.body])
  // Hold the same SQLite transaction in a third process (the test runner).
  // The writers must both wait until it releases, rather than merely happen
  // to execute sequentially after the start barrier.
  const blocker = new DatabaseSync(`${file}.lock.sqlite`)
  blocker.exec('BEGIN IMMEDIATE')
  try {
    a.child.send({ baseRevision: 1, values: values('process A') })
    b.child.send({ baseRevision: 1, values: values('process B') })
    await Promise.all([a.started, b.started])
    const first = await Promise.race([
      a.result.then(() => 'completed'), b.result.then(() => 'completed'),
      new Promise(resolve => setTimeout(() => resolve('blocked'), 150)),
    ])
    assert.equal(first, 'blocked', 'writers must wait for the other process lock')
  } finally {
    blocker.exec('ROLLBACK')
    blocker.close()
  }
  const results = await Promise.all([a.result, b.result])
  const success = results.find(result => result.status === 200)
  const conflict = results.find(result => result.status === 409)
  assert.ok(success && conflict, JSON.stringify(results))
  assert.equal(success.body.revision, 2)
  assert.deepEqual(conflict.body, { error: 'CANVAS_REVISION_CONFLICT', snapshot: success.body })
  assert.deepEqual((await payload(handler)).body, success.body)
  assert.equal((await stat(`${file}.lock.sqlite`)).mode & 0o777, 0o600)
})

test('legacy string envelopes and array catalogs preserve all content', async t => {
  const { handler } = await setup(t)
  const legacy = { [catalog]: JSON.stringify([{ id: 'a', meta: { x: 2 } }]), [project('a')]: JSON.stringify(values()[project('a')]) }
  const saved = await payload(handler, 'POST', { baseRevision: 0, values: legacy })
  assert.deepEqual(saved.body.values, legacy)
  assert.deepEqual((await payload(handler)).body.values, legacy)
})

test('corruption and invalid disk snapshots fail closed without overwrite or path disclosure', async t => {
  const { file, handler } = await setup(t)
  await payload(handler, 'POST', { baseRevision: 0, values: values() })
  for (const corrupt of ['{bad json', JSON.stringify({ schemaVersion: 1, revision: 9, values: { [catalog]: { projects: [{ id: 'missing' }] } } }), JSON.stringify({ schemaVersion: 2, revision: 0, values: {} })]) {
    await writeFile(file, corrupt)
    for (const result of [await payload(handler), await payload(handler, 'POST', { baseRevision: 0, values: values('new') })]) {
      assert.deepEqual(result, { status: 503, body: { error: 'CANVAS_STORE_UNAVAILABLE' } })
      assert.ok(!JSON.stringify(result).includes(file))
    }
    assert.equal(await readFile(file, 'utf8'), corrupt)
  }
  const invalidUtf8 = Buffer.from([0x7b, 0x22, 0xff, 0x22, 0x3a, 0x31, 0x7d])
  await writeFile(file, invalidUtf8)
  assert.equal((await payload(handler)).status, 503)
  assert.equal((await payload(handler, 'POST', { baseRevision: 0, values: {} })).status, 503)
  assert.deepEqual(await readFile(file), invalidUtf8)
})

test('rejects malformed inputs, dangerous paths and incomplete or mismatched catalog closure', async t => {
  const { handler } = await setup(t)
  const invalid = [
    'bad json', {}, { baseRevision: -1, values: {} }, { baseRevision: 0, values: {}, extra: true },
    { baseRevision: 0, values: { 'thoughtdag:settings': {} } },
    { baseRevision: 0, values: { [project('a')]: { nodes: [] } } },
    { baseRevision: 0, values: { [catalog]: { projects: [{ id: 'a' }] } } },
    { baseRevision: 0, values: { [catalog]: { projects: [] }, [project('a')]: { nodes: [] } } },
    { baseRevision: 0, values: { [catalog]: [{ id: 'a' }, { id: 'a' }], [project('a')]: { nodes: [] } } },
    { baseRevision: 0, values: { [catalog]: [{ id: '../a' }], [project('../a')]: { nodes: [] } } },
    { baseRevision: 0, values: { [catalog]: [{ id: '__proto__' }], [project('__proto__')]: { nodes: [] } } },
    { baseRevision: 0, values: { [catalog]: [{ id: 'a' }], [project('a')]: { state: { nodes: 'bad' } } } },
    { baseRevision: 0, values: { [catalog]: [{ id: 'a' }], [project('a')]: '{bad' } },
    '{"baseRevision":0,"values":{"thoughtdag:projects":[{"id":"a"}],"thoughtdag:project:a":{"nodes":[],"data":{"__proto__":{"polluted":true}}}}}',
    { baseRevision: 0, values: { [catalog]: '[{"id":"a","constructor":{}}]', [project('a')]: { nodes: [] } } },
    '{"baseRevision":0,"values":{"thoughtdag:projects":{"projects":[],"measurement":1e400}}}',
  ]
  for (const item of invalid) assert.equal((await payload(handler, 'POST', item)).status, 400, JSON.stringify(item))
  assert.deepEqual((await payload(handler)).body, { enabled: true, revision: 0, values: {} })
  assert.equal({}.polluted, undefined)
})

test('limits UTF-8 request bytes, including streamed requests with no content-length', async t => {
  const { handler } = await setup(t)
  const over = JSON.stringify({ baseRevision: 0, values: { [catalog]: { projects: [], description: '界'.repeat(5_592_406) } } })
  assert.ok(Buffer.byteLength(over) > 16 * 1024 * 1024)
  assert.equal((await payload(handler, 'POST', over)).status, 413)
  const requestWithLength = new Request('http://localhost/', { method: 'POST', headers: { 'content-length': String(16 * 1024 * 1024 + 1) }, body: '{}' })
  assert.equal((await handler(requestWithLength)).status, 413)
  let chunks = 0
  let canceled = false
  const stream = new ReadableStream({
    pull(controller) {
      chunks++
      if (chunks <= 64) controller.enqueue(new Uint8Array(1024 * 1024))
      else controller.close()
    },
    cancel() { canceled = true },
  })
  const streamed = new Request('http://localhost/', { method: 'POST', body: stream, duplex: 'half' })
  assert.equal((await handler(streamed)).status, 413)
  assert.equal(canceled, true)
  assert.ok(chunks <= 18, `read ${chunks} MiB before rejecting`)
  assert.equal((await payload(handler)).body.revision, 0)
  const prefix = '{"baseRevision":0,"values":{"thoughtdag:projects":{"projects":[],"description":"'
  const suffix = '"}}}'
  const exact = prefix + 'x'.repeat(16 * 1024 * 1024 - Buffer.byteLength(prefix + suffix)) + suffix
  assert.equal(Buffer.byteLength(exact), 16 * 1024 * 1024)
  assert.equal((await payload(handler, 'POST', exact)).status, 200)
})

test('disabled mode and protected connection route registration', async t => {
  const { file } = await setup(t)
  const disabled = createSharedCanvasesHandler({ file, enabled: false })
  assert.deepEqual(await payload(disabled), { status: 200, body: { enabled: false } })
  assert.equal((await payload(disabled, 'POST', '{')).status, 405)
  await assert.rejects(stat(file), { code: 'ENOENT' })
  const registrations = []
  const ctx = { inject(dependencies, callback) {
    assert.deepEqual(dependencies, ['connection'])
    callback({ connection: { fetch: { register: route => registrations.push(route) } }, effect: effect => effect() })
  } }
  registerSharedCanvases(ctx, { sharedCanvasFile: file })
  registerSharedCanvases(ctx, { sharedCanvases: true, sharedCanvasFile: file })
  assert.equal(registrations.length, 4)
  for (let i = 0; i < registrations.length; i += 2) {
    assert.equal(registrations[i].path, SHARED_CANVASES_PATH)
    assert.deepEqual(registrations[i].methods, ['GET'])
    assert.equal(registrations[i].requestBody, 'buffered')
    assert.equal(registrations[i + 1].path, SHARED_CANVASES_WRITE_PATH)
    assert.deepEqual(registrations[i + 1].methods, ['POST'])
    assert.equal(registrations[i + 1].requestBody, 'streaming')
  }
  assert.deepEqual(await payload(registrations[0].fetch), { status: 200, body: { enabled: false } })
  assert.equal((await payload(registrations[1].fetch, 'POST', { baseRevision: 0, values: values() })).status, 405)
  assert.equal((await payload(registrations[3].fetch, 'POST', { baseRevision: 0, values: values() })).status, 200)
  assert.deepEqual((await payload(registrations[2].fetch)).body.values, values())
})

test('HTTP transport handles buffered GET and streaming POST with an early size limit', { timeout: 15000 }, async t => {
  const { file } = await setup(t)
  const routes = new Map()
  const ctx = { inject(_dependencies, callback) {
    callback({ connection: { fetch: { register: route => routes.set(route.path, route) } }, effect: effect => effect() })
  } }
  registerSharedCanvases(ctx, { sharedCanvases: true, sharedCanvasFile: file })
  const carrier = {
    requestBodyMode({ method, url }) {
      const route = routes.get(url.pathname)
      return route?.methods.includes(method) ? route.requestBody : 'buffered'
    },
    fetch(request, peer) {
      assert.equal(peer.principal.kind, 'owner')
      const route = routes.get(new URL(request.url).pathname)
      return route?.methods.includes(request.method) ? route.fetch(request) : Promise.resolve(new Response(null, { status: 404 }))
    },
  }
  const server = http.createServer((req, res) => {
    bridge(req, res, carrier, { principal: { kind: 'owner' } }).catch(() => {
      if (!res.headersSent) res.writeHead(500)
      res.end()
    })
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)) })
  const origin = `http://127.0.0.1:${server.address().port}`
  const initial = await fetch(origin + SHARED_CANVASES_PATH)
  assert.equal(initial.status, 200)
  assert.deepEqual(await initial.json(), { enabled: true, revision: 0, values: {} })
  const committed = await fetch(origin + SHARED_CANVASES_WRITE_PATH, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ baseRevision: 0, values: values() }),
  })
  assert.equal(committed.status, 200)
  const expected = await committed.json()
  assert.deepEqual(expected, { enabled: true, revision: 1, values: values() })

  // Send only a tiny prefix while declaring a body larger than the limit.
  // A buffered carrier would wait for the rest; the streaming handler rejects
  // based on the header and closes the unread request.
  const oversized = await new Promise((resolve, reject) => {
    const req = http.request(origin + SHARED_CANVASES_WRITE_PATH, {
      method: 'POST', headers: { 'content-length': String(16 * 1024 * 1024 + 1) },
    }, response => {
      response.resume()
      response.on('end', () => resolve({ status: response.statusCode, connection: response.headers.connection }))
      response.on('error', reject)
    })
    req.on('error', reject)
    t.after(() => req.destroy())
    req.write('{')
  })
  assert.deepEqual(oversized, { status: 413, connection: 'close' })
  const after = await fetch(origin + SHARED_CANVASES_PATH)
  assert.equal(after.status, 200)
  assert.deepEqual(await after.json(), expected)
})

test('registerSharedCanvases enables on desktopPersistence or PHYTORY_DESKTOP_HOST=1 and defaults under PHYTORY_DATA_DIR', async t => {
  const root = await mkdtemp(join(tmpdir(), 'shared-canvases-desktop-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const prevDir = process.env.PHYTORY_DATA_DIR
  const prevDesktop = process.env.PHYTORY_DESKTOP_HOST
  process.env.PHYTORY_DATA_DIR = root
  process.env.PHYTORY_DESKTOP_HOST = '1'
  t.after(() => {
    if (prevDir === undefined) delete process.env.PHYTORY_DATA_DIR
    else process.env.PHYTORY_DATA_DIR = prevDir
    if (prevDesktop === undefined) delete process.env.PHYTORY_DESKTOP_HOST
    else process.env.PHYTORY_DESKTOP_HOST = prevDesktop
  })

  const routes = []
  const ctx = { inject(_deps, cb) { cb({ connection: { fetch: { register: r => routes.push(r) } }, effect: fn => fn() }) } }
  registerSharedCanvases(ctx, {})
  assert.equal(routes.length, 2)
  const written = await payload(routes[1].fetch, 'POST', { baseRevision: 0, values: values() })
  assert.equal(written.status, 200)
  assert.equal((await stat(join(root, 'canvases', 'workbench.json'))).isFile(), true)
})
