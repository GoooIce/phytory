import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { Script } from 'node:vm'
import { createMaterialsHandler } from './materials.mjs'
import { inject as hostPluginInject } from './index.mjs'

const source = await readFile(new URL('./client.js', import.meta.url), 'utf8')

function loadAdapter(t, overrides = {}) {
  const calls = [], cleanups = []
  const session = {
    projections: { faceOf: () => ({ getSnapshot: () => 'standard' }) },
    getSnapshot: () => ({ openState: 'ready', running: false, removed: false }),
    subscribe: () => () => {},
    beginSubmission(value) { calls.push({ kind: 'begin', value }); return { requestId: 'request-1', abandon() {} } },
    async prompt(parts) { calls.push({ kind: 'prompt', parts }); return { ok: true } },
  }
  const rawRemote = overrides.remote ?? {}
  const ctxBase = {
    sessions: {
      list: { getSnapshot: () => ({ byId: { 'session-1': { id: 'session-1', cwd: '/ws/one' } } }) },
      retain: () => ({ ready: Promise.resolve({ session }), release() {} }),
    },
    workspaces: {
      list: {
        getSnapshot: () => ({
          phase: 'ready',
          state: 'ready',
          items: [
            { workspaceId: 'ws-1', title: '工作区一', path: '/ws/one', sessionIds: ['session-1'] },
            { workspaceId: 'ws-empty', title: '空工作区', path: '/ws/empty', sessionIds: [] },
          ],
        }),
      },
    },
    uiSession: { sessionStatus: { getSnapshot: () => new Map(), subscribe: () => () => {} } },
    slots: { inject() {}, register: () => () => {} },
    layout: {},
    locale: { register: () => () => {}, bind: () => key => key },
    effect(fn) { cleanups.push(fn()) },
    ...overrides,
  }
  let plugin
  const window = { __ModuleLoader__: { load(spec) { plugin = spec.factory(() => ({ createElement() {} })) } }, setTimeout() {} }
  new Script(source, { importModuleDynamically: () => new Promise(() => {}) }).runInNewContext({
    window,
    Uint8Array,
    AbortSignal,
    console: { warn() {}, info() {}, error() {} },
    performance: { now: () => 0 },
    localStorage: { getItem: () => null },
    location: { search: '?tdPanel=off' },
    URLSearchParams,
    URL,
    document: { head: { querySelector: () => ({ textContent: '' }), querySelectorAll: () => [] } },
  })
  const declaredInject = new Set(Array.isArray(plugin.inject) ? plugin.inject : [])
  const createGuardedRemote = (extraInjected = new Set()) => new Proxy(rawRemote, {
    get(target, prop) {
      if (typeof prop === 'string' && !declaredInject.has(`remote.${prop}`) && !extraInjected.has(`remote.${prop}`)) {
        throw new Error(`cannot get property "remote.${prop}" without inject`)
      }
      return target[prop]
    },
  })
  const ctx = new Proxy({
    ...ctxBase,
    remote: createGuardedRemote(),
    inject(deps, cb) {
      const list = Array.isArray(deps) ? deps : []
      for (const dep of list) {
        if (dep === 'remote') continue
        if (dep.startsWith('remote.')) {
          const key = dep.slice('remote.'.length)
          if (rawRemote[key] === undefined) return undefined
        } else if (ctxBase[dep] === undefined) {
          return undefined
        }
      }
      const extra = new Set(list)
      return cb({ ...ctxBase, remote: createGuardedRemote(extra) })
    },
  }, {
    get(target, prop) {
      if (
        typeof prop === 'string'
        && prop !== 'effect'
        && prop !== 'inject'
        && prop !== 'then'
        && !declaredInject.has(prop)
      ) {
        throw new Error(`cannot get property "${prop}" without inject`)
      }
      return target[prop]
    },
  })
  plugin.apply(ctx)
  t.after(() => { for (const cleanup of cleanups.reverse()) cleanup?.() })
  return { plugin, calls, host: window.__dshThoughtDagHost }
}

test('zero-upload @path 协议下禁止上传字节或发送 base64 图片附件，仅发送 text part', async t => {
  const { plugin, calls, host } = loadAdapter(t)
  assert.equal(plugin.inject.includes('fileUpload'), false)

  const observer = await host.canvasExecution.observe('session-1', () => {})
  await observer.submit('请检查 @data/counts.csv 与 @.phytory/materials/excerpt-1.png', async () => {}, undefined, [])
  const promptCall = calls.find(call => call.kind === 'prompt')
  assert.equal(promptCall.parts.length, 1)
  assert.equal(promptCall.parts[0].type, 'text')
  assert.match(promptCall.parts[0].text, /@data\/counts\.csv/)

  await assert.rejects(
    observer.submit('解释图', async () => {}, undefined, [{ kind: 'image', name: 'paper-p6.png', data: 'data:image/png;base64,QUJD' }]),
    /@path/,
  )
  await assert.rejects(
    observer.submit('阅读论文', async () => {}, undefined, [{ kind: 'file', name: 'paper.pdf', bytes: new Uint8Array([1, 2, 3]) }]),
    /@path/,
  )
  observer.release()
})

test('remote.fileReferences 匹配唯一工作区路径、歧义与无会话降级', async t => {
  const { host } = loadAdapter(t, {
    remote: {
      fileReferences: {
        async list(sessionId, query) {
          assert.equal(sessionId, 'session-1')
          if (query === 'counts.csv') {
            return { ok: true, value: [{ path: 'data/counts.csv', kind: 'file' }] }
          }
          if (query === 'dup.csv') {
            return { ok: true, value: [{ path: 'a/dup.csv', kind: 'file' }, { path: 'b/dup.csv', kind: 'file' }] }
          }
          if (query === 'exp1') {
            return { ok: true, value: [{ path: 'raw/exp1', kind: 'directory' }] }
          }
          return { ok: true, value: [] }
        },
      },
    },
  })

  const workspaces = host.researchMaterials.listWorkspaces()
  assert.equal(workspaces[0].path, '/ws/one')

  const matched = JSON.parse(JSON.stringify(await host.researchMaterials.findWorkspaceMatches('ws-1', 'counts.csv', false)))
  assert.deepEqual(matched, { status: 'matched', workspacePath: 'data/counts.csv', candidates: ['data/counts.csv'] })

  const dirMatched = JSON.parse(JSON.stringify(await host.researchMaterials.findWorkspaceMatches('ws-1', 'exp1', true)))
  assert.deepEqual(dirMatched, { status: 'matched', workspacePath: 'raw/exp1', candidates: ['raw/exp1'] })

  const ambiguous = JSON.parse(JSON.stringify(await host.researchMaterials.findWorkspaceMatches('ws-1', 'dup.csv', false)))
  assert.deepEqual(ambiguous, { status: 'ambiguous', candidates: ['a/dup.csv', 'b/dup.csv'] })

  const unmatched = JSON.parse(JSON.stringify(await host.researchMaterials.findWorkspaceMatches('ws-1', 'missing.csv', false)))
  assert.deepEqual(unmatched, { status: 'unmatched', candidates: [] })

  const noSession = JSON.parse(JSON.stringify(await host.researchMaterials.findWorkspaceMatches('ws-empty', 'counts.csv', false)))
  assert.deepEqual(noSession, { status: 'unmatched', candidates: [], reason: 'no-session' })
})

test('.phytory/materials/ 摘录路由落盘 .md 与 .png 并拒绝路径穿越与越界输入', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-materials-test-'))
  const wsDir = join(root, 'workspace')
  const outsideDir = join(root, 'outside')
  await mkdir(wsDir, { recursive: true })
  await mkdir(outsideDir, { recursive: true })
  t.after(async () => { await rm(root, { recursive: true, force: true }) })

  const handler = createMaterialsHandler({
    workspaceRegistry: {
      get: id => (id === 'ws-1' ? { id: 'ws-1', path: wsDir } : undefined),
    },
  })

  const callRoute = async (body, headers = { host: 'localhost:3080', origin: 'http://localhost:3080' }, method = 'POST') => {
    const req = Readable.from([Buffer.from(JSON.stringify(body))])
    req.method = method
    req.url = '/thoughtdag/api/materials/excerpts'
    req.headers = headers
    const res = {
      status: 0,
      headers: {},
      body: null,
      writeHead(status, hdrs) { this.status = status; this.headers = hdrs },
      end(raw) { this.body = JSON.parse(raw) },
    }
    await handler(req, res)
    return res
  }

  // 1. Valid text excerpt -> excerpt-<id>.md with provenance header
  const textRes = await callRoute({
    workspaceId: 'ws-1',
    id: 'excerpt-text-1',
    kind: 'text',
    content: 'Maize root length increased by 18%.',
    provenance: { kind: 'pdf-text', filename: 'paper.pdf', page: 4, sourceNodeId: 'pdf-1' },
  })
  assert.equal(textRes.status, 200)
  assert.equal(textRes.body.relativePath, '.phytory/materials/excerpt-text-1.md')
  const mdText = await readFile(join(wsDir, '.phytory/materials/excerpt-text-1.md'), 'utf8')
  assert.match(mdText, /^---\nexcerptId: "excerpt-text-1"/)
  assert.match(mdText, /page: 4/)
  assert.match(mdText, /Maize root length increased by 18%\./)

  // 2. Valid PNG excerpt -> excerpt-<id>.png
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01])
  const pngRes = await callRoute({
    workspaceId: 'ws-1',
    id: 'img-1',
    kind: 'image',
    pngDataUrl: `data:image/png;base64,${pngBytes.toString('base64')}`,
    provenance: { kind: 'pdf-image', filename: 'paper.pdf', page: 6 },
  })
  assert.equal(pngRes.status, 200)
  assert.equal(pngRes.body.relativePath, '.phytory/materials/excerpt-img-1.png')
  const savedPng = await readFile(join(wsDir, '.phytory/materials/excerpt-img-1.png'))
  assert.equal(savedPng.equals(pngBytes), true)

  // 3. Path traversal & bad input rejections (400 / 403 / 404)
  assert.equal((await callRoute({ workspaceId: 'ws-1', id: '../escape', kind: 'text', content: 'x' })).status, 400)
  assert.equal((await callRoute({ workspaceId: 'ws-1', id: 'a/b', kind: 'text', content: 'x' })).status, 400)
  assert.equal((await callRoute({ workspaceId: 'ws-1', id: 'bad-png', kind: 'image', pngBase64: Buffer.from('not-png').toString('base64') })).status, 400)
  assert.equal((await callRoute({ workspaceId: 'missing', id: 'ok-1', kind: 'text', content: 'x' })).status, 404)
  assert.equal((await callRoute({ workspaceId: 'ws-1', id: 'ok-1', kind: 'text', content: 'x' }, { host: 'evil.example', origin: 'http://evil.example' })).status, 403)
  assert.equal((await callRoute({ workspaceId: 'ws-1', id: 'ok-1', kind: 'text', content: 'x' }, { host: 'localhost:3080?evil=1', origin: 'http://localhost:3080' })).status, 403)
  assert.equal((await callRoute({ workspaceId: 'ws-1', id: 'ok-1', kind: 'text', content: 'x' }, { host: 'localhost:3080#evil', origin: 'http://localhost:3080' })).status, 403)
  assert.equal((await callRoute({ workspaceId: 'ws-1', id: 'ok-1', kind: 'text', content: 'x' }, { host: 'localhost:3080', origin: 'http://other.local' })).status, 403)

  // 4. Symlink escape inside .phytory/materials rejected with 403
  await writeFile(join(outsideDir, 'target.md'), 'outside')
  await symlink(join(outsideDir, 'target.md'), join(wsDir, '.phytory/materials/excerpt-sym.md'))
  assert.equal((await callRoute({ workspaceId: 'ws-1', id: 'sym', kind: 'text', content: 'overwrite' })).status, 403)
  assert.equal(await readFile(join(outsideDir, 'target.md'), 'utf8'), 'outside')
})

test('host.researchMaterials.probeDatabase 请求 GET /thoughtdag/api/materials/db-probe 并规范化成功与失败响应', async t => {
  const fetchCalls = []
  let nextResponse = {
    ok: true,
    status: 200,
    async json() {
      return {
        engine: 'sqlite',
        tables: [{ name: 'samples', kind: 'table', rowCount: 2, columns: [{ name: 'gene', type: 'TEXT' }] }],
        truncated: false,
        warnings: [],
      }
    },
  }
  const { host } = (() => {
    const cleanups = []
    const ctx = {
      sessions: { list: { getSnapshot: () => ({ byId: {} }) }, retain: () => ({ ready: Promise.resolve({}), release() {} }) },
      workspaces: { list: { getSnapshot: () => ({ phase: 'ready', state: 'ready', items: [] }) } },
      uiSession: { sessionStatus: { getSnapshot: () => new Map(), subscribe: () => () => {} } },
      slots: { inject() {}, register: () => () => {} },
      layout: {},
      locale: { register: () => () => {}, bind: () => key => key },
      effect(fn) { cleanups.push(fn()) },
    }
    let plugin
    const window = { __ModuleLoader__: { load(spec) { plugin = spec.factory(() => ({ createElement() {} })) } }, setTimeout() {} }
    new Script(source, { importModuleDynamically: () => new Promise(() => {}) }).runInNewContext({
      window,
      Uint8Array,
      AbortSignal,
      console: { warn() {}, info() {}, error() {} },
      performance: { now: () => 0 },
      localStorage: { getItem: () => null },
      location: { search: '?tdPanel=off' },
      URLSearchParams,
      URL,
      document: { head: { querySelector: () => ({ textContent: '' }), querySelectorAll: () => [] } },
      fetch: async (url, init) => {
        fetchCalls.push({ url, init })
        if (nextResponse instanceof Error) throw nextResponse
        return nextResponse
      },
    })
    plugin.apply(ctx)
    t.after(() => { for (const cleanup of cleanups.reverse()) cleanup?.() })
    return { host: window.__dshThoughtDagHost }
  })()

  const okRes = JSON.parse(JSON.stringify(await host.researchMaterials.probeDatabase('ws-1', 'data/study.sqlite')))
  assert.equal(fetchCalls[0].url, '/thoughtdag/api/materials/db-probe?workspaceId=ws-1&path=data%2Fstudy.sqlite')
  assert.equal(fetchCalls[0].init.method, 'GET')
  assert.equal(fetchCalls[0].init.credentials, 'same-origin')
  assert.deepEqual(okRes, {
    ok: true,
    engine: 'sqlite',
    tables: [{ name: 'samples', kind: 'table', rowCount: 2, columns: [{ name: 'gene', type: 'TEXT' }] }],
    truncated: false,
    warnings: [],
  })

  nextResponse = {
    ok: false,
    status: 422,
    async json() { return { error: '数据库损坏' } },
  }
  const errRes = JSON.parse(JSON.stringify(await host.researchMaterials.probeDatabase('ws-1', 'bad.sqlite')))
  assert.deepEqual(errRes, { ok: false, status: 422, error: '数据库损坏' })

  nextResponse = new Error('network down')
  const netErr = JSON.parse(JSON.stringify(await host.researchMaterials.probeDatabase('ws-1', 'bad.sqlite')))
  assert.deepEqual(netErr, { ok: false, status: 0, error: 'network down' })

  const invalidRes = JSON.parse(JSON.stringify(await host.researchMaterials.probeDatabase('', 'data/study.sqlite')))
  assert.equal(invalidRes.ok, false)
  assert.equal(invalidRes.status, 400)
})

test('apply(ctx) 遵循 Cordis inject 声明且不提前读取未声明的 remote.fileReferences', async t => {
  const { plugin, host: unavailableHost } = loadAdapter(t)
  assert.equal(plugin.inject.includes('remote.fileReferences'), false)

  const unavailable = JSON.parse(JSON.stringify(await unavailableHost.researchMaterials.listFileReferences('ws-1', 'counts.csv')))
  assert.deepEqual(unavailable, { available: false, reason: 'unavailable', items: [] })

  const { host: injectedHost } = loadAdapter(t, {
    remote: {
      fileReferences: {
        async list(sessionId, query) {
          assert.equal(sessionId, 'session-1')
          assert.equal(query, 'counts.csv')
          return { ok: true, value: [{ path: 'data/counts.csv', kind: 'file' }] }
        },
      },
    },
  })
  const listed = JSON.parse(JSON.stringify(await injectedHost.researchMaterials.listFileReferences('ws-1', 'counts.csv')))
  assert.deepEqual(listed, { available: true, items: [{ path: 'data/counts.csv', kind: 'file' }] })
})

test('dsh plugin inject 声明 workspaceRegistry 且 /excerpts 在 Cordis 严格 Proxy 下安全读取或返回 503', async t => {
  assert.equal(hostPluginInject.includes('workspaceRegistry'), true)

  const root = await mkdtemp(join(tmpdir(), 'dsh-materials-proxy-'))
  const wsDir = join(root, 'workspace')
  await mkdir(wsDir, { recursive: true })
  t.after(async () => { await rm(root, { recursive: true, force: true }) })

  const createCordisProxy = registry => new Proxy({
    get(name) {
      return name === 'workspaceRegistry' ? registry : undefined
    },
  }, {
    get(target, prop) {
      if (prop === 'get') return target.get
      throw new Error(`cannot get property "${String(prop)}" without inject`)
    },
  })

  const callExcerpts = async handler => {
    const req = Readable.from([Buffer.from(JSON.stringify({
      workspaceId: 'ws-1',
      id: 'proxy-1',
      kind: 'text',
      content: 'ZmHSP40 excerpt',
      provenance: { kind: 'pdf-text', filename: 'paper.pdf', page: 1 },
    }))])
    req.method = 'POST'
    req.url = '/thoughtdag/api/materials/excerpts'
    req.headers = { host: 'localhost:3080', origin: 'http://localhost:3080' }
    const res = {
      status: 0,
      headers: {},
      body: null,
      writeHead(status, hdrs) { this.status = status; this.headers = hdrs },
      end(raw) { this.body = JSON.parse(raw) },
    }
    await handler(req, res)
    return res
  }

  const okHandler = createMaterialsHandler(createCordisProxy({
    get: id => (id === 'ws-1' ? { id: 'ws-1', path: wsDir } : undefined),
  }))
  const okRes = await callExcerpts(okHandler)
  assert.equal(okRes.status, 200)
  assert.equal(okRes.body.relativePath, '.phytory/materials/excerpt-proxy-1.md')

  const missingHandler = createMaterialsHandler(createCordisProxy(undefined))
  const missingRes = await callExcerpts(missingHandler)
  assert.equal(missingRes.status, 503)
  assert.equal(missingRes.body.error, 'workspace registry unavailable')
})

test('GET /thoughtdag/api/materials/workspace-read 读取工作区白名单文本文件并防路径穿越、符号链接逃逸与超限截断', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-ws-read-'))
  const wsDir = join(root, 'workspace')
  const outsideDir = join(root, 'outside')
  await mkdir(join(wsDir, 'research', 'literature-reviews'), { recursive: true })
  await mkdir(outsideDir, { recursive: true })
  t.after(async () => { await rm(root, { recursive: true, force: true }) })

  await writeFile(join(wsDir, 'research', 'literature-reviews', 'summary.md'), '# Review\nExternal literature.\n', 'utf8')
  await writeFile(join(wsDir, 'research', 'script.R'), 'library(ggplot2)\n', 'utf8')
  await writeFile(join(wsDir, 'research', 'binary.bin'), Buffer.from([0x00, 0x01, 0x02]))
  const bigContent = 'A'.repeat(600 * 1024)
  await writeFile(join(wsDir, 'research', 'large.txt'), bigContent, 'utf8')
  await writeFile(join(outsideDir, 'secret.md'), 'top secret', 'utf8')
  await symlink(join(outsideDir, 'secret.md'), join(wsDir, 'research', 'escape.md'))

  const handler = createMaterialsHandler({
    workspaceRegistry: {
      get: id => (id === 'ws-1' ? { id: 'ws-1', path: wsDir } : undefined),
    },
  })

  const callRead = async (query, headers = { host: 'localhost:3080' }, method = 'GET') => {
    const req = {
      method,
      url: `/thoughtdag/api/materials/workspace-read?${query}`,
      headers,
    }
    const res = {
      status: 0,
      headers: {},
      body: null,
      writeHead(status, hdrs) { this.status = status; this.headers = hdrs },
      end(raw) { this.body = JSON.parse(raw) },
    }
    await handler(req, res)
    return res
  }

  // 1. Valid read (.md and .R)
  const mdRes = await callRead('workspaceId=ws-1&path=research%2Fliterature-reviews%2Fsummary.md')
  assert.equal(mdRes.status, 200)
  assert.deepEqual(mdRes.body, {
    path: 'research/literature-reviews/summary.md',
    name: 'summary.md',
    size: Buffer.byteLength('# Review\nExternal literature.\n', 'utf8'),
    truncated: false,
    content: '# Review\nExternal literature.\n',
  })

  const rRes = await callRead('workspaceId=ws-1&path=research%2Fscript.R')
  assert.equal(rRes.status, 200)
  assert.equal(rRes.body.name, 'script.R')
  assert.equal(rRes.body.content, 'library(ggplot2)\n')

  // 2. Oversize file truncated cleanly at 512 KB
  const bigRes = await callRead('workspaceId=ws-1&path=research%2Flarge.txt')
  assert.equal(bigRes.status, 200)
  assert.equal(bigRes.body.truncated, true)
  assert.equal(bigRes.body.size, 600 * 1024)
  assert.equal(Buffer.byteLength(bigRes.body.content, 'utf8'), 512 * 1024)

  // 3. Disallowed extension, path traversal, symlink escape, missing file, CSRF Host/Origin
  assert.equal((await callRead('workspaceId=ws-1&path=research%2Fbinary.bin')).status, 400)
  assert.equal((await callRead('workspaceId=ws-1&path=..%2Foutside%2Fsecret.md')).status, 400)
  assert.equal((await callRead('workspaceId=ws-1&path=%2Fetc%2Fpasswd')).status, 400)
  assert.equal((await callRead('workspaceId=ws-1&path=research%2Fescape.md')).status, 403)
  assert.equal((await callRead('workspaceId=ws-1&path=research%2Fmissing.md')).status, 404)
  assert.equal((await callRead('workspaceId=ws-1&path=research%2Fliterature-reviews%2Fsummary.md', { host: 'evil.example' })).status, 403)
  assert.equal((await callRead('workspaceId=ws-1&path=research%2Fliterature-reviews%2Fsummary.md', { host: 'localhost:3080', origin: 'http://evil.example' })).status, 403)
})

test('POST /thoughtdag/api/materials/open-path opens verified workspace files/dirs and rejects escapes or symlinks', async t => {
  const root = await mkdtemp(join(tmpdir(), 'phytory-open-path-'))
  const wsDir = join(root, 'ws')
  const outside = join(root, 'outside.md')
  await mkdir(join(wsDir, '.phytory', 'work', 'triage'), { recursive: true })
  await writeFile(join(wsDir, '.phytory', 'work', 'triage', '01-item.md'), '# Item\n', 'utf8')
  await writeFile(outside, 'secret\n', 'utf8')
  await symlink(outside, join(wsDir, 'escape.md'))
  t.after(() => rm(root, { recursive: true, force: true }))

  const openedTargets = []
  const handler = createMaterialsHandler({
    workspaceRegistry: { get: id => (id === 'ws-open' ? { id: 'ws-open', path: wsDir } : undefined) },
  }, {
    openPath: async target => { openedTargets.push(target) },
  })

  const callOpen = async (body, headers = { host: 'localhost:3080', origin: 'http://localhost:3080' }) => {
    const raw = Buffer.from(JSON.stringify(body), 'utf8')
    const req = {
      method: 'POST',
      url: '/thoughtdag/api/materials/open-path',
      headers,
      async *[Symbol.asyncIterator]() { yield raw },
    }
    const res = {
      status: 0,
      headers: {},
      body: null,
      writeHead(s, h) { this.status = s; this.headers = h },
      end(b) { this.body = b ? JSON.parse(b) : null },
    }
    await handler(req, res)
    return res
  }

  const okFile = await callOpen({ workspaceId: 'ws-open', path: '.phytory/work/triage/01-item.md' })
  assert.equal(okFile.status, 200)
  assert.equal(okFile.body.ok, true)
  assert.equal(openedTargets.length, 1)

  const okDir = await callOpen({ workspaceId: 'ws-open', path: '.' })
  assert.equal(okDir.status, 200)
  assert.equal(openedTargets.length, 2)

  assert.equal((await callOpen({ workspaceId: 'ws-open', path: '../outside.md' })).status, 400)
  assert.equal((await callOpen({ workspaceId: 'ws-open', path: 'escape.md' })).status, 403)
  assert.equal((await callOpen({ workspaceId: 'ws-open', path: 'missing.md' })).status, 404)
})
