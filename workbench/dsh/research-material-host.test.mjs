import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, symlink, truncate, writeFile } from 'node:fs/promises'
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

test('GET /tree & /search browse and search workspace without active dsh session, skip ignored dirs, and reject escapes', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-ws-tree-'))
  const wsDir = join(root, 'workspace')
  const outsideDir = join(root, 'outside')
  await mkdir(join(wsDir, 'data', 'nested'), { recursive: true })
  await mkdir(join(wsDir, '.git', 'objects'), { recursive: true })
  await mkdir(join(wsDir, 'node_modules', 'pkg'), { recursive: true })
  await mkdir(join(wsDir, '.venv', 'bin'), { recursive: true })
  await mkdir(outsideDir, { recursive: true })
  t.after(async () => { await rm(root, { recursive: true, force: true }) })

  await writeFile(join(wsDir, 'README.md'), '# Project\n', 'utf8')
  await writeFile(join(wsDir, '.DS_Store'), 'junk', 'utf8')
  await writeFile(join(wsDir, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8')
  await writeFile(join(wsDir, 'node_modules', 'pkg', 'index.js'), 'module.exports = 1\n', 'utf8')
  await writeFile(join(wsDir, '.venv', 'bin', 'python'), '#!/bin/sh\n', 'utf8')
  await writeFile(join(wsDir, 'data', 'counts.csv'), 'gene,val\nZm1,10\n', 'utf8')
  await writeFile(join(wsDir, 'data', 'nested', 'notes.md'), 'nested note', 'utf8')
  await writeFile(join(outsideDir, 'secret.txt'), 'top secret', 'utf8')
  await symlink(join(outsideDir, 'secret.txt'), join(wsDir, 'data', 'escape.txt'))
  await symlink(outsideDir, join(wsDir, 'escape-dir'))

  // Note: NO sessions service at all in ctx!
  const handler = createMaterialsHandler({
    workspaceRegistry: { get: id => (id === 'ws-1' ? { id: 'ws-1', path: wsDir } : undefined) },
  })

  const callGet = async (subpathWithQuery, headers = { host: 'localhost:3080' }) => {
    const req = { method: 'GET', url: `/thoughtdag/api/materials${subpathWithQuery}`, headers }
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

  // Root tree skips .git, node_modules, .venv, .DS_Store, and escaping symlink dirs
  const rootTree = await callGet('/tree?workspaceId=ws-1')
  assert.equal(rootTree.status, 200)
  assert.equal(rootTree.body.path, '')
  assert.deepEqual(
    rootTree.body.entries.map(e => ({ path: e.path, kind: e.kind })),
    [
      { path: 'data', kind: 'directory' },
      { path: 'README.md', kind: 'file' },
    ],
  )

  // Subdir tree skips escaping symlink files
  const dataTree = await callGet('/tree?workspaceId=ws-1&path=data')
  assert.equal(dataTree.status, 200)
  assert.deepEqual(
    dataTree.body.entries.map(e => ({ path: e.path, kind: e.kind })),
    [
      { path: 'data/nested', kind: 'directory' },
      { path: 'data/counts.csv', kind: 'file' },
    ],
  )

  // Recursive depth tree includes nested files and respects limit
  const deepTree = await callGet('/tree?workspaceId=ws-1&path=data&depth=3&limit=2')
  assert.equal(deepTree.status, 200)
  assert.equal(deepTree.body.entries.length, 2)
  assert.equal(deepTree.body.truncated, true)

  // Search works without active session, skips ignored dirs & symlinks
  const searchCounts = await callGet('/search?workspaceId=ws-1&q=counts')
  assert.equal(searchCounts.status, 200)
  assert.deepEqual(searchCounts.body.items.map(i => i.path), ['data/counts.csv'])

  const searchIgnored = await callGet('/search?workspaceId=ws-1&q=index.js')
  assert.equal(searchIgnored.status, 200)
  assert.deepEqual(searchIgnored.body.items, [])

  const searchEscape = await callGet('/search?workspaceId=ws-1&q=secret')
  assert.equal(searchEscape.status, 200)
  assert.deepEqual(searchEscape.body.items, [])

  // Security rejections: traversal, control chars, escaping symlink dir
  assert.equal((await callGet('/tree?workspaceId=ws-1&path=..%2Foutside')).status, 400)
  assert.equal((await callGet('/tree?workspaceId=ws-1&path=data%00bad')).status, 400)
  assert.equal((await callGet('/tree?workspaceId=ws-1&path=escape-dir')).status, 403)
  assert.equal((await callGet('/search?workspaceId=ws-1&q=bad%00ctrl')).status, 400)
})

test('GET /workspace-bytes reads bounded binary slices with sha256/size headers and POST /stat probes paths safely', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-ws-bytes-'))
  const wsDir = join(root, 'workspace')
  const outsideDir = join(root, 'outside')
  await mkdir(join(wsDir, 'papers'), { recursive: true })
  await mkdir(outsideDir, { recursive: true })
  t.after(async () => { await rm(root, { recursive: true, force: true }) })

  const pdfBytes = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0x0a, 0x00, 0xff, 0xfe])
  await writeFile(join(wsDir, 'papers', 'study.pdf'), pdfBytes)
  await writeFile(join(outsideDir, 'secret.pdf'), 'outside-secret')
  await symlink(join(outsideDir, 'secret.pdf'), join(wsDir, 'papers', 'escape.pdf'))

  const handler = createMaterialsHandler({
    workspaceRegistry: { get: id => (id === 'ws-1' ? { id: 'ws-1', path: wsDir } : undefined) },
  })

  const callBytes = async (query, headers = { host: 'localhost:3080' }) => {
    const req = { method: 'GET', url: `/thoughtdag/api/materials/workspace-bytes?${query}`, headers }
    const res = {
      status: 0,
      headers: {},
      raw: null,
      writeHead(s, h) { this.status = s; this.headers = h },
      end(b) { this.raw = Buffer.isBuffer(b) ? b : Buffer.from(b ?? '') },
    }
    await handler(req, res)
    return res
  }

  // Full binary read
  const full = await callBytes('workspaceId=ws-1&path=papers%2Fstudy.pdf')
  assert.equal(full.status, 200)
  assert.equal(full.headers['content-type'], 'application/octet-stream')
  assert.equal(full.raw.equals(pdfBytes), true)
  assert.equal(full.headers['x-phytory-size'], String(pdfBytes.length))
  assert.equal(full.headers['x-phytory-truncated'], '0')
  assert.match(full.headers['x-phytory-sha256'], /^[a-f0-9]{64}$/)

  // Bounded slice read
  const slice = await callBytes('workspaceId=ws-1&path=papers%2Fstudy.pdf&offset=4&length=5')
  assert.equal(slice.status, 200)
  assert.equal(slice.raw.equals(pdfBytes.subarray(4, 9)), true)
  assert.equal(slice.headers['x-phytory-offset'], '4')
  assert.equal(slice.headers['x-phytory-bytes-read'], '5')
  assert.equal(slice.headers['x-phytory-truncated'], '1')

  // Rejections on workspace-bytes
  assert.equal((await callBytes('workspaceId=ws-1&path=..%2Foutside%2Fsecret.pdf')).status, 400)
  assert.equal((await callBytes('workspaceId=ws-1&path=papers%2Fstudy%00.pdf')).status, 400)
  assert.equal((await callBytes('workspaceId=ws-1&path=papers%2Fescape.pdf')).status, 403)
  assert.equal((await callBytes('workspaceId=ws-1&path=papers%2Fmissing.pdf')).status, 404)

  // POST /stat batch existence & fingerprint check
  const callStat = async (body, headers = { host: 'localhost:3080', origin: 'http://localhost:3080' }) => {
    const req = Readable.from([Buffer.from(JSON.stringify(body))])
    req.method = 'POST'
    req.url = '/thoughtdag/api/materials/stat'
    req.headers = headers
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

  const statRes = await callStat({
    workspaceId: 'ws-1',
    paths: ['papers/study.pdf', 'papers', 'papers/gone.pdf'],
  })
  assert.equal(statRes.status, 200)
  assert.equal(statRes.body.items.length, 3)
  assert.equal(statRes.body.items[0].exists, true)
  assert.equal(statRes.body.items[0].kind, 'file')
  assert.equal(statRes.body.items[0].size, pdfBytes.length)
  assert.equal(statRes.body.items[0].sha256, full.headers['x-phytory-sha256'])
  assert.equal(statRes.body.items[1].exists, true)
  assert.equal(statRes.body.items[1].kind, 'directory')
  assert.equal(statRes.body.items[2].exists, false)

  // Rejections on POST /stat
  assert.equal((await callStat({ workspaceId: 'ws-1', paths: ['../outside/secret.pdf'] })).status, 400)
  assert.equal((await callStat({ workspaceId: 'ws-1', paths: ['papers/bad\u0007.pdf'] })).status, 400)
  assert.equal((await callStat({ workspaceId: 'ws-1', paths: ['papers/escape.pdf'] })).status, 403)
})

test('POST /imports writes content-hashed deduplicated copies under .phytory/runtime/imports/ and ensures .phytory/.gitignore ignores runtime/', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-ws-imports-'))
  const wsDir = join(root, 'workspace')
  const outsideDir = join(root, 'outside')
  await mkdir(wsDir, { recursive: true })
  await mkdir(outsideDir, { recursive: true })
  t.after(async () => { await rm(root, { recursive: true, force: true }) })

  const handler = createMaterialsHandler({
    workspaceRegistry: { get: id => (id === 'ws-1' ? { id: 'ws-1', path: wsDir } : undefined) },
  })

  const callImportRaw = async (query, bytes, headers = { host: 'localhost:3080', origin: 'http://localhost:3080', 'content-type': 'application/octet-stream' }) => {
    const req = Readable.from([bytes])
    req.method = 'POST'
    req.url = `/thoughtdag/api/materials/imports?${query}`
    req.headers = headers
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

  // 1. First import creates .phytory/.gitignore with runtime/ and writes hashed file
  const bytesV1 = Buffer.from('version 1 report payload', 'utf8')
  const first = await callImportRaw('workspaceId=ws-1&filename=report.pdf', bytesV1)
  assert.equal(first.status, 200)
  assert.match(first.body.relativePath, /^\.phytory\/runtime\/imports\/report-[a-f0-9]{12}\.pdf$/)
  assert.equal(first.body.deduplicated, false)
  assert.equal((await readFile(join(wsDir, first.body.relativePath))).equals(bytesV1), true)

  const gitignore = await readFile(join(wsDir, '.phytory', '.gitignore'), 'utf8')
  assert.ok(gitignore.split(/\r?\n/).some(line => line.trim() === 'runtime/'), '.phytory/.gitignore must ignore runtime/')

  // 2. Same filename + same content deduplicates without overwrite
  const dup = await callImportRaw('workspaceId=ws-1&filename=report.pdf', bytesV1)
  assert.equal(dup.status, 200)
  assert.equal(dup.body.relativePath, first.body.relativePath)
  assert.equal(dup.body.deduplicated, true)

  // 3. Same filename + different content writes distinct hashed path, preserving v1
  const bytesV2 = Buffer.from('version 2 updated payload', 'utf8')
  const second = await callImportRaw('workspaceId=ws-1&filename=report.pdf', bytesV2)
  assert.equal(second.status, 200)
  assert.notEqual(second.body.relativePath, first.body.relativePath)
  assert.equal((await readFile(join(wsDir, first.body.relativePath))).equals(bytesV1), true)
  assert.equal((await readFile(join(wsDir, second.body.relativePath))).equals(bytesV2), true)

  // 4. Existing .phytory/.gitignore without runtime/ gets runtime/ appended
  await writeFile(join(wsDir, '.phytory', '.gitignore'), '*.tmp\n', 'utf8')
  const afterAppend = await callImportRaw('workspaceId=ws-1&filename=notes.md', Buffer.from('# hi\n'))
  assert.equal(afterAppend.status, 200)
  const updatedGitignore = await readFile(join(wsDir, '.phytory', '.gitignore'), 'utf8')
  assert.match(updatedGitignore, /\*\.tmp/)
  assert.ok(updatedGitignore.split(/\r?\n/).some(line => line.trim() === 'runtime/'))

  // 5. Folder bundle child import
  const bundled = await callImportRaw('workspaceId=ws-1&filename=counts.csv&bundleDir=exp-abc123456789&relativePath=sub%2Fcounts.csv', Buffer.from('a,b\n1,2\n'))
  assert.equal(bundled.status, 200)
  assert.equal(bundled.body.relativePath, '.phytory/runtime/imports/exp-abc123456789/sub/counts.csv')

  // 6. Reject path traversal, control chars, and symlink targets
  assert.equal((await callImportRaw('workspaceId=ws-1&filename=..%2Fevil.pdf', bytesV1)).status, 400)
  assert.equal((await callImportRaw('workspaceId=ws-1&filename=bad%00.pdf', bytesV1)).status, 400)
  assert.equal((await callImportRaw('workspaceId=ws-1&filename=a.csv&bundleDir=..&relativePath=a.csv', bytesV1)).status, 400)
  assert.equal((await callImportRaw('workspaceId=ws-1&filename=a.csv&bundleDir=ok-1&relativePath=..%2Fescape.csv', bytesV1)).status, 400)

  // Symlinked .phytory/runtime/imports target rejected
  await writeFile(join(outsideDir, 'owned.txt'), 'keep')
  const symPayload = Buffer.from('symlink test payload')
  const probe = await callImportRaw('workspaceId=ws-1&filename=probe-only.txt', symPayload)
  const targetName = probe.body.filename.replace('probe-only', 'sym-target')
  await symlink(join(outsideDir, 'owned.txt'), join(wsDir, '.phytory', 'runtime', 'imports', targetName))
  assert.equal((await callImportRaw('workspaceId=ws-1&filename=sym-target.txt', symPayload)).status, 403)
  assert.equal(await readFile(join(outsideDir, 'owned.txt'), 'utf8'), 'keep')
})

test('GET/PUT /source-cache manages sha256-keyed companion Markdown cache with stale detection and security checks', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-ws-cache-'))
  const wsDir = join(root, 'workspace')
  const outsideDir = join(root, 'outside')
  await mkdir(join(wsDir, 'docs'), { recursive: true })
  await mkdir(outsideDir, { recursive: true })
  t.after(async () => { await rm(root, { recursive: true, force: true }) })

  await writeFile(join(wsDir, 'docs', 'protocol.docx'), Buffer.from('fake-docx-v1'))
  await writeFile(join(outsideDir, 'secret.docx'), Buffer.from('secret'))
  await symlink(join(outsideDir, 'secret.docx'), join(wsDir, 'docs', 'escape.docx'))

  const handler = createMaterialsHandler({
    workspaceRegistry: { get: id => (id === 'ws-1' ? { id: 'ws-1', path: wsDir } : undefined) },
  })

  const callRoute = async (method, urlPath, body, headers = { host: 'localhost:3080', origin: 'http://localhost:3080' }) => {
    const req = body !== undefined ? Readable.from([Buffer.from(JSON.stringify(body))]) : {}
    req.method = method
    req.url = `/thoughtdag/api/materials${urlPath}`
    req.headers = headers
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

  // Get live sha256 via /stat
  const stat1 = await callRoute('POST', '/stat', { workspaceId: 'ws-1', paths: ['docs/protocol.docx'] })
  const sha1 = stat1.body.items[0].sha256
  assert.match(sha1, /^[a-f0-9]{64}$/)

  // Cache miss initially
  const miss = await callRoute('GET', `/source-cache?workspaceId=ws-1&sha256=${sha1}&sourcePath=docs%2Fprotocol.docx`)
  assert.equal(miss.status, 200)
  assert.equal(miss.body.hit, false)
  assert.equal(miss.body.stale, false)

  // Write companion Markdown cache
  const putRes = await callRoute('PUT', '/source-cache', {
    workspaceId: 'ws-1',
    sourceSha256: sha1,
    sourcePath: 'docs/protocol.docx',
    format: 'docx',
    content: '# Protocol V1\n\nStep 1.\n',
  })
  assert.equal(putRes.status, 200)
  assert.equal(putRes.body.relativePath, `.phytory/runtime/source-cache/${sha1}.md`)
  const gitignore = await readFile(join(wsDir, '.phytory', '.gitignore'), 'utf8')
  assert.ok(gitignore.split(/\r?\n/).some(line => line.trim() === 'runtime/'))

  // Cache hit
  const hit = await callRoute('GET', `/source-cache?workspaceId=ws-1&sha256=${sha1}&sourcePath=docs%2Fprotocol.docx`)
  assert.equal(hit.status, 200)
  assert.equal(hit.body.hit, true)
  assert.equal(hit.body.stale, false)
  assert.equal(hit.body.content, '# Protocol V1\n\nStep 1.\n')

  // Source modified -> stale detected automatically
  await writeFile(join(wsDir, 'docs', 'protocol.docx'), Buffer.from('fake-docx-v2-changed'))
  const staleRes = await callRoute('GET', `/source-cache?workspaceId=ws-1&sha256=${sha1}&sourcePath=docs%2Fprotocol.docx`)
  assert.equal(staleRes.status, 200)
  assert.equal(staleRes.body.hit, false)
  assert.equal(staleRes.body.stale, true)
  assert.notEqual(staleRes.body.currentSha256, sha1)

  // Rebuild cache for new sha256
  const sha2 = staleRes.body.currentSha256
  const rebuildRes = await callRoute('PUT', '/source-cache', {
    workspaceId: 'ws-1',
    sourceSha256: sha2,
    sourcePath: 'docs/protocol.docx',
    format: 'docx',
    content: '# Protocol V2\n',
  })
  assert.equal(rebuildRes.status, 200)
  const hit2 = await callRoute('GET', `/source-cache?workspaceId=ws-1&sourcePath=docs%2Fprotocol.docx`)
  assert.equal(hit2.status, 200)
  assert.equal(hit2.body.hit, true)
  assert.equal(hit2.body.sha256, sha2)
  assert.equal(hit2.body.content, '# Protocol V2\n')

  // Security rejections: invalid sha256, traversal, control chars, escaping symlink sourcePath
  assert.equal((await callRoute('GET', '/source-cache?workspaceId=ws-1&sha256=..%2Fevil')).status, 400)
  assert.equal((await callRoute('GET', '/source-cache?workspaceId=ws-1&sourcePath=..%2Foutside%2Fsecret.docx')).status, 400)
  assert.equal((await callRoute('GET', '/source-cache?workspaceId=ws-1&sourcePath=docs%2Fescape.docx')).status, 403)
  assert.equal((await callRoute('PUT', '/source-cache', { workspaceId: 'ws-1', sourceSha256: 'bad', content: 'x' })).status, 400)
})

test('client.js researchMaterials exposes session-independent workspace tree, search, bytes, stat, import, and source-cache methods', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-client-materials-'))
  const wsDir = join(root, 'workspace')
  await mkdir(join(wsDir, 'data'), { recursive: true })
  await writeFile(join(wsDir, 'data', 'counts.csv'), 'gene,val\nA,1\n', 'utf8')
  t.after(async () => { await rm(root, { recursive: true, force: true }) })

  const handler = createMaterialsHandler({
    workspaceRegistry: { get: id => (id === 'ws-empty' ? { id: 'ws-empty', path: wsDir } : undefined) },
  })

  const mockFetch = async (url, init = {}) => {
    const method = (init.method || 'GET').toUpperCase()
    const bodyBuf = init.body === undefined
      ? null
      : Buffer.isBuffer(init.body)
        ? init.body
        : init.body instanceof Uint8Array
          ? Buffer.from(init.body)
          : init.body instanceof ArrayBuffer
            ? Buffer.from(init.body)
            : Buffer.from(String(init.body), 'utf8')
    const req = bodyBuf ? Readable.from([bodyBuf]) : {}
    req.method = method
    req.url = String(url)
    req.headers = {
      host: 'localhost:3080',
      ...(method !== 'GET' ? { origin: 'http://localhost:3080' } : {}),
      ...Object.fromEntries(Object.entries(init.headers || {}).map(([k, v]) => [k.toLowerCase(), v])),
    }
    const res = {
      status: 0,
      headers: {},
      raw: Buffer.alloc(0),
      writeHead(s, h) {
        this.status = s
        this.headers = Object.fromEntries(Object.entries(h || {}).map(([k, v]) => [k.toLowerCase(), String(v)]))
      },
      end(b) {
        this.raw = b ? (Buffer.isBuffer(b) ? b : Buffer.from(b)) : Buffer.alloc(0)
      },
    }
    await handler(req, res)
    return {
      ok: res.status >= 200 && res.status < 300,
      status: res.status,
      headers: { get: name => res.headers[String(name).toLowerCase()] ?? null },
      async json() { return JSON.parse(res.raw.toString('utf8')) },
      async arrayBuffer() { return res.raw.buffer.slice(res.raw.byteOffset, res.raw.byteOffset + res.raw.byteLength) },
    }
  }

  const cleanups = []
  const ctx = {
    sessions: { list: { getSnapshot: () => ({ byId: {} }) }, retain: () => ({ ready: Promise.resolve({}), release() {} }) },
    workspaces: {
      list: {
        getSnapshot: () => ({
          phase: 'ready',
          state: 'ready',
          items: [{ workspaceId: 'ws-empty', title: '无会话工作区', path: wsDir, sessionIds: [] }],
        }),
      },
    },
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
    ArrayBuffer,
    AbortSignal,
    console: { warn() {}, info() {}, error() {} },
    performance: { now: () => 0 },
    localStorage: { getItem: () => null },
    location: { search: '?tdPanel=off' },
    URLSearchParams,
    URL,
    document: { head: { querySelector: () => ({ textContent: '' }), querySelectorAll: () => [] } },
    fetch: mockFetch,
  })
  plugin.apply(ctx)
  t.after(() => { for (const cleanup of cleanups.reverse()) cleanup?.() })

  const rmApi = window.__dshThoughtDagHost.researchMaterials

  // Tree & search work with zero active dsh sessions
  const tree = JSON.parse(JSON.stringify(await rmApi.listWorkspaceTree('ws-empty', { path: '' })))
  assert.equal(tree.ok, true)
  assert.deepEqual(tree.entries.map(e => e.path), ['data'])

  const search = JSON.parse(JSON.stringify(await rmApi.searchWorkspaceFiles('ws-empty', 'counts')))
  assert.equal(search.ok, true)
  assert.deepEqual(search.items.map(i => i.path), ['data/counts.csv'])

  // findWorkspaceMatches also succeeds without active session when fetch is available
  const matched = JSON.parse(JSON.stringify(await rmApi.findWorkspaceMatches('ws-empty', 'counts.csv', false)))
  assert.deepEqual(matched, { status: 'matched', workspacePath: 'data/counts.csv', candidates: ['data/counts.csv'] })

  // Binary slice read
  const bytesRes = await rmApi.readWorkspaceBytes({ workspaceId: 'ws-empty', path: 'data/counts.csv', offset: 0, length: 4 })
  assert.equal(bytesRes.ok, true)
  assert.equal(Buffer.from(bytesRes.bytes).toString('utf8'), 'gene')
  assert.equal(bytesRes.truncated, true)
  assert.match(bytesRes.sha256, /^[a-f0-9]{64}$/)

  // Batch stat
  const statRes = JSON.parse(JSON.stringify(await rmApi.statWorkspacePaths('ws-empty', ['data/counts.csv', 'missing.csv'])))
  assert.equal(statRes.ok, true)
  assert.equal(statRes.items[0].exists, true)
  assert.equal(statRes.items[1].exists, false)

  // External import
  const impRes = JSON.parse(JSON.stringify(await rmApi.importExternalFile({
    workspaceId: 'ws-empty',
    filename: 'ext.txt',
    bytes: new Uint8Array(Buffer.from('external content')),
  })))
  assert.equal(impRes.ok, true)
  assert.match(impRes.relativePath, /^\.phytory\/runtime\/imports\/ext-[a-f0-9]{12}\.txt$/)

  // Source cache round-trip
  const putCache = JSON.parse(JSON.stringify(await rmApi.writeSourceCache({
    workspaceId: 'ws-empty',
    sourceSha256: bytesRes.sha256,
    sourcePath: 'data/counts.csv',
    content: '# Cache\n',
  })))
  assert.equal(putCache.ok, true)
  const getCache = JSON.parse(JSON.stringify(await rmApi.readSourceCache({
    workspaceId: 'ws-empty',
    sha256: bytesRes.sha256,
    sourcePath: 'data/counts.csv',
  })))
  assert.equal(getCache.ok, true)
  assert.equal(getCache.hit, true)
  assert.equal(getCache.content, '# Cache\n')
})

test('GET /source-cache treats >64 MB sourcePath files as stale/unverifiable instead of silently returning cached content', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-oversized-cache-'))
  const wsDir = join(root, 'workspace')
  await mkdir(join(wsDir, 'docs'), { recursive: true })
  t.after(async () => { await rm(root, { recursive: true, force: true }) })

  // Create a sparse file > 64 MB (MAX_HASH_FILE_BYTES = 64 * 1024 * 1024)
  const bigPath = join(wsDir, 'docs', 'huge.docx')
  await writeFile(bigPath, Buffer.from('seed'))
  await truncate(bigPath, 64 * 1024 * 1024 + 1)

  const cachedSha = 'a'.repeat(64)
  const handler = createMaterialsHandler({
    workspaceRegistry: { get: id => (id === 'ws-big' ? { id: 'ws-big', path: wsDir } : undefined) },
  })

  const callJson = async (method, subpathWithQuery, body) => {
    const raw = body !== undefined ? Buffer.from(JSON.stringify(body), 'utf8') : null
    const req = {
      method,
      url: `/thoughtdag/api/materials${subpathWithQuery}`,
      headers: {
        host: 'localhost:3080',
        ...(method !== 'GET' ? { origin: 'http://localhost:3080', 'content-type': 'application/json' } : {}),
      },
      ...(raw ? { async *[Symbol.asyncIterator]() { yield raw } } : {}),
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

  // Seed a source-cache entry under cachedSha
  const putRes = await callJson('PUT', '/source-cache', {
    workspaceId: 'ws-big',
    sourceSha256: cachedSha,
    content: '# Stale Cached Markdown\n',
    format: 'docx',
  })
  assert.equal(putRes.status, 200)

  // With sourcePath pointing to >64 MB file, hash cannot be verified: MUST return stale: true, hit: false
  const getWithSha = await callJson(
    'GET',
    `/source-cache?workspaceId=ws-big&sha256=${cachedSha}&sourcePath=docs%2Fhuge.docx`,
  )
  assert.equal(getWithSha.status, 200)
  assert.equal(getWithSha.body.hit, false)
  assert.equal(getWithSha.body.stale, true)
  assert.equal(getWithSha.body.reason, 'source_too_large_to_hash')
  assert.equal(getWithSha.body.expectedSha256, cachedSha)

  // Also without sha256 param, >64 MB sourcePath returns stale: true, hit: false
  const getOnlyPath = await callJson(
    'GET',
    '/source-cache?workspaceId=ws-big&sourcePath=docs%2Fhuge.docx',
  )
  assert.equal(getOnlyPath.status, 200)
  assert.equal(getOnlyPath.body.hit, false)
  assert.equal(getOnlyPath.body.stale, true)
  assert.equal(getOnlyPath.body.reason, 'source_too_large_to_hash')

  // /workspace-read rejects unknown and duplicate query parameters via shared validateQueryParams
  assert.equal((await callJson('GET', '/workspace-read?workspaceId=ws-big&path=docs%2Fhuge.docx&extra=1')).status, 400)
  assert.equal((await callJson('GET', '/workspace-read?workspaceId=ws-big&workspaceId=ws-big&path=docs%2Fhuge.docx')).status, 400)

  // /imports deduplicates repeated identical payloads for both single-file and bundleDir imports
  const payload = Buffer.from('dedup-content-bytes').toString('base64')
  const imp1 = await callJson('POST', '/imports', { workspaceId: 'ws-big', filename: 'note.txt', contentBase64: payload })
  assert.equal(imp1.status, 200)
  assert.equal(imp1.body.deduplicated, false)
  const imp2 = await callJson('POST', '/imports', { workspaceId: 'ws-big', filename: 'note.txt', contentBase64: payload })
  assert.equal(imp2.status, 200)
  assert.equal(imp2.body.deduplicated, true)

  const b1 = await callJson('POST', '/imports', {
    workspaceId: 'ws-big',
    filename: 'a.txt',
    bundleDir: 'bundle-1234',
    relativePath: 'sub/a.txt',
    contentBase64: payload,
  })
  assert.equal(b1.status, 200)
  assert.equal(b1.body.deduplicated, false)
  const b2 = await callJson('POST', '/imports', {
    workspaceId: 'ws-big',
    filename: 'a.txt',
    bundleDir: 'bundle-1234',
    relativePath: 'sub/a.txt',
    contentBase64: payload,
  })
  assert.equal(b2.status, 200)
  assert.equal(b2.body.deduplicated, true)
})
