import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import {
  SCREEN_INK_ANNOTATE_TOOL_NAME,
  SCREEN_INK_API_BASE_PATH,
  SCREEN_INK_CLEAR_TOOL_NAME,
  SCREEN_INK_PRIMITIVE_KINDS,
  buildScreenInkAttachmentFilename,
  extractScreenInkMetadataMarkers,
} from '../../packages/workbench-protocols/src/screen-ink-contract.mjs'
import { createHostBridge } from './client-src/host-bridge.mjs'
import { registerScreenInkHost } from './screen-ink-host.mjs'
import { makeFetchReq, makeNodeReq } from './test-host.mjs'

function createFakeDshHostCtx() {
  const registeredTools = new Map()
  const webHandlers = new Map()
  const fetchHandlers = new Map()
  const emitter = new EventEmitter()
  const effectDisposers = []

  const tools = {
    register(def) {
      registeredTools.set(def.name, def)
      return () => {
        if (registeredTools.get(def.name) === def) registeredTools.delete(def.name)
      }
    },
    get(name) {
      return registeredTools.get(name)
    },
    list() {
      return [...registeredTools.keys()]
    },
  }

  const webServer = {
    register(spec) {
      webHandlers.set(spec.path, spec.handler)
      return () => webHandlers.delete(spec.path)
    },
  }

  const connection = {
    fetch: {
      register(spec) {
        fetchHandlers.set(spec.path, spec)
        return () => fetchHandlers.delete(spec.path)
      },
    },
  }

  const ctx = {
    tools,
    webServer,
    connection,
    get(name) {
      if (name === 'tools') return tools
      if (name === 'webServer') return webServer
      if (name === 'connection') return connection
      return undefined
    },
    inject(deps, cb) {
      if (deps.includes('connection')) {
        cb({ connection, effect: ctx.effect, get: ctx.get })
      }
    },
    on(event, fn) {
      emitter.on(event, fn)
      return () => emitter.off(event, fn)
    },
    emit(event, ...args) {
      emitter.emit(event, ...args)
    },
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') effectDisposers.push(dispose)
      return dispose
    },
  }

  async function callRoute(method, pathname, body) {
    const handler = webHandlers.get(SCREEN_INK_API_BASE_PATH)
    assert.ok(handler, `prefix handler not found: ${SCREEN_INK_API_BASE_PATH}`)
    const req = makeNodeReq(method, pathname, body)
    let status = 200
    let rawBody = ''
    const res = {
      headersSent: false,
      writableEnded: false,
      writeHead(code) { status = code; this.headersSent = true },
      end(chunk = '') { rawBody += String(chunk); this.writableEnded = true },
    }
    await handler(req, res)
    return { status, json: rawBody ? JSON.parse(rawBody) : null }
  }

  async function callFetchRoute(method, apiPath, body) {
    const spec = fetchHandlers.get(apiPath)
    assert.ok(spec, `fetch route not found: ${apiPath}`)
    const response = await spec.fetch(makeFetchReq(method, apiPath, body))
    return { status: response.status, json: await response.json() }
  }

  return {
    ctx,
    tools,
    callRoute,
    callFetchRoute,
    hasFetchRoute(apiPath) {
      return fetchHandlers.has(apiPath)
    },
    dispose() {
      for (const d of effectDisposers.reverse()) d()
    },
  }
}

test('screen_ink_annotate renders all 5 primitives and auto-clears on turn end, turn cancel, new turn, TTL expiry, agent dispose, and emergency clear', async () => {
  const dispatched = []
  const fake = createFakeDshHostCtx()
  registerScreenInkHost(fake.ctx, {
    experimentalDesktopCapabilitiesEnabled: true,
    dispatchOverlay: (cmd) => dispatched.push(cmd),
  })

  const annotateTool = fake.tools.get(SCREEN_INK_ANNOTATE_TOOL_NAME)
  const clearTool = fake.tools.get(SCREEN_INK_CLEAR_TOOL_NAME)
  assert.ok(annotateTool, 'expected screen_ink_annotate tool')
  assert.ok(clearTool, 'expected screen_ink_clear tool')

  const execCtx = { agent: { session: { id: 'sess-1' } } }
  const allFive = [
    { kind: 'highlight_box', x: 0.1, y: 0.1, width: 0.25, height: 0.15, color: 'accent', label: 'Export button' },
    { kind: 'circle', cx: 0.5, cy: 0.5, r: 0.08, color: 'warn', label: 'Anomaly' },
    { kind: 'arrow', fromX: 0.2, fromY: 0.3, toX: 0.45, toY: 0.45, color: 'danger' },
    { kind: 'spotlight_dim', x: 0.08, y: 0.08, width: 0.3, height: 0.2, opacity: 0.5 },
    { kind: 'short_label', x: 0.6, y: 0.2, text: 'Click Run', color: 'info' },
  ]
  assert.deepEqual(allFive.map((p) => p.kind).sort(), [...SCREEN_INK_PRIMITIVE_KINDS].sort())

  const res1 = await annotateTool.execute({
    coordinateSpace: 'normalized',
    displayId: '2',
    ttlMs: 12000,
    primitives: allFive,
  }, execCtx)
  assert.equal(res1.ok, true)
  assert.equal(res1.primitiveCount, 5)
  assert.equal(dispatched.at(-1)?.action, 'annotate')
  assert.equal(dispatched.at(-1)?.primitives.length, 5)
  assert.equal(dispatched.at(-1)?.sessionId, 'sess-1')

  // 1. turn/end auto-clears
  fake.ctx.emit('session/event', { id: 'sess-1' }, { type: 'turn/end' })
  assert.equal(dispatched.at(-1)?.action, 'clear')
  assert.equal(dispatched.at(-1)?.reason, 'turn-end')

  // 2. turn/cancelled auto-clears
  await annotateTool.execute({ primitives: [allFive[0]] }, execCtx)
  fake.ctx.emit('session/event', { id: 'sess-1' }, { type: 'turn/cancelled' })
  assert.equal(dispatched.at(-1)?.action, 'clear')
  assert.equal(dispatched.at(-1)?.reason, 'turn-cancelled')

  // 3. New turn started (`turn/start` or `user/message`) auto-clears previous guidance
  await annotateTool.execute({ primitives: [allFive[1]] }, execCtx)
  fake.ctx.emit('session/event', { id: 'sess-1' }, { type: 'user/message' })
  assert.equal(dispatched.at(-1)?.action, 'clear')
  assert.equal(dispatched.at(-1)?.reason, 'new-turn')

  // 4. Explicit screen_ink_clear tool clears immediately
  await annotateTool.execute({ primitives: [allFive[2]] }, execCtx)
  const clrRes = await clearTool.execute({ reason: 'done-guiding' }, execCtx)
  assert.equal(clrRes.ok, true)
  assert.equal(dispatched.at(-1)?.action, 'clear')
  assert.equal(dispatched.at(-1)?.reason, 'done-guiding')

  // 5. Emergency stop HTTP route POST /thoughtdag/api/screen-ink/clear clears immediately
  await annotateTool.execute({ primitives: [allFive[3]] }, execCtx)
  const httpClear = await fake.callRoute('POST', `${SCREEN_INK_API_BASE_PATH}/clear`, {
    reason: 'pause-all-perception',
  })
  assert.equal(httpClear.status, 200)
  assert.equal(httpClear.json.ok, true)
  assert.equal(dispatched.at(-1)?.action, 'clear')
  assert.equal(dispatched.at(-1)?.reason, 'pause-all-perception')

  // 6. TTL expiry auto-clears
  await annotateTool.execute({ primitives: [allFive[4]], ttlMs: 25 }, execCtx)
  await new Promise((resolve) => setTimeout(resolve, 60))
  assert.equal(dispatched.at(-1)?.action, 'clear')
  assert.equal(dispatched.at(-1)?.reason, 'ttl-expired')

  // 7. agent/disposed auto-clears
  await annotateTool.execute({ primitives: [allFive[0]] }, execCtx)
  fake.ctx.emit('agent/disposed', { agent: { id: 'sess-1' } })
  assert.equal(dispatched.at(-1)?.action, 'clear')
  assert.equal(dispatched.at(-1)?.reason, 'agent-disposed')

  fake.dispose()
})

test('registerScreenInkHost gates screen_ink_annotate & screen_ink_clear on experimentalDesktopCapabilitiesEnabled and withdraws them when disabled', async () => {
  const dispatched = []
  const fake = createFakeDshHostCtx()
  registerScreenInkHost(fake.ctx, {
    dispatchOverlay: (cmd) => dispatched.push(cmd),
  })

  // Default OFF -> zero Screen Ink tools exposed
  assert.equal(fake.tools.get(SCREEN_INK_ANNOTATE_TOOL_NAME), undefined)
  assert.equal(fake.tools.get(SCREEN_INK_CLEAR_TOOL_NAME), undefined)

  // Hot-enable via POST /config -> tools mount immediately
  const onRes = await fake.callRoute('POST', `${SCREEN_INK_API_BASE_PATH}/config`, {
    experimentalDesktopCapabilitiesEnabled: true,
  })
  assert.equal(onRes.status, 200)
  assert.equal(onRes.json.enabled, true)
  assert.ok(fake.tools.get(SCREEN_INK_ANNOTATE_TOOL_NAME))
  assert.ok(fake.tools.get(SCREEN_INK_CLEAR_TOOL_NAME))

  // Annotate while enabled
  const tool = fake.tools.get(SCREEN_INK_ANNOTATE_TOOL_NAME)
  const annRes = await tool.execute({
    primitives: [{ kind: 'highlight_box', x: 0.1, y: 0.1, width: 0.2, height: 0.2 }],
  }, {})
  assert.equal(annRes.ok, true)

  // Hot-disable -> tools immediately withdrawn and active overlay cleared
  const offRes = await fake.callRoute('POST', `${SCREEN_INK_API_BASE_PATH}/config`, {
    experimentalDesktopCapabilitiesEnabled: false,
  })
  assert.equal(offRes.status, 200)
  assert.equal(offRes.json.enabled, false)
  assert.equal(fake.tools.get(SCREEN_INK_ANNOTATE_TOOL_NAME), undefined)
  assert.equal(fake.tools.get(SCREEN_INK_CLEAR_TOOL_NAME), undefined)
  assert.equal(dispatched.at(-1)?.action, 'clear')

  fake.dispose()
})

test('POST /thoughtdag/api/screen-ink/snapshot/authorize is retired while /state, /config, /clear remain mounted (ADR-0043)', async () => {
  const host = createFakeDshHostCtx()
  registerScreenInkHost(host.ctx, {})

  const stateRes = await host.callRoute('GET', `${SCREEN_INK_API_BASE_PATH}/state`)
  assert.equal(stateRes.status, 200)
  assert.equal(stateRes.json.enabled, false)

  const removedWeb = await host.callRoute('POST', `${SCREEN_INK_API_BASE_PATH}/snapshot/authorize`, {
    snapshotId: 'ink-removed-1',
    sessionId: 'sess-1',
    apps: ['Zotero'],
  })
  assert.equal(removedWeb.status, 404)
  assert.equal(host.hasFetchRoute('/api/screen-ink/snapshot/authorize'), false)
  host.dispose()
})

test('host-bridge observer.submit uploads Screen Ink composite image directly via dsh-client-file-upload with zero /snapshot/authorize requests', async () => {
  const sessionId = 'sess-ink-1'
  const beginCalls = []
  const promptCalls = []
  const uploadCalls = []
  const fetchCalls = []

  const session = {
    getSnapshot: () => ({ openState: 'open', running: false, removed: false, openError: null }),
    subscribe: () => () => {},
    projections: { faceOf: () => ({ getSnapshot: () => 'standard' }) },
    beginSubmission: (input) => {
      beginCalls.push(input)
      return { requestId: 'req-ink-1', abandon() {} }
    },
    prompt: async (parts, mode, opts, requestId) => {
      promptCalls.push({ parts, mode, opts, requestId })
      return { ok: true }
    },
  }

  const fakeFileUpload = {
    async uploadImage(sid, data, mediaType, name) {
      uploadCalls.push({ sid, byteLength: data.size ?? data.byteLength, mediaType, name })
      return {
        ok: true,
        value: {
          receiptId: 'rcpt-img-001',
          image: {
            attachmentId: 'att-img-001',
            mediaType,
            bytes: data.size ?? data.byteLength,
            width: 640,
            height: 480,
            name,
          },
        },
      }
    },
  }

  const bridge = createHostBridge({
    sessions: {
      list: { getSnapshot: () => ({ byId: { [sessionId]: { id: sessionId } } }) },
      refresh: async () => {},
      retain: () => ({ ready: Promise.resolve({ session, eventSource: null }), release() {} }),
    },
    uiSession: {},
    uiWorkspace: {},
    workspaces: { list: { getSnapshot: () => ({ items: [] }) } },
    layout: {},
    locale: { getSnapshot: () => ({ active: 'zh-CN' }), bind: () => (k) => k },
    getFileUpload: () => fakeFileUpload,
    fetchImpl: async (url, init) => {
      fetchCalls.push({ url: String(url), method: init?.method })
      return new Response(JSON.stringify({ ok: false, error: 'unexpected_fetch' }), { status: 500 })
    },
    tWorkbench: (k) => k,
  })

  const observer = await bridge.canvasExecution.observe(sessionId, () => {})
  const pngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4])
  const res = await observer.submit(
    '请看我圈出来的这个报错弹窗',
    async () => {},
    undefined,
    [],
    {
      skipPresetCheck: true,
      attachments: [
        {
          kind: 'screen-ink-snapshot',
          snapshotId: 'ink-snap-777',
          source: 'user-capture',
          apps: ['Prism'],
          capturedAt: '2026-12-19T15:00:00.000Z',
          strokeCount: 2,
          mediaType: 'image/png',
          dataBase64: pngBytes.toString('base64'),
        },
      ],
    },
  )

  assert.equal(res.accepted, true)
  assert.equal(fetchCalls.length, 0, 'direct Screen Ink upload must not call /snapshot/authorize or extra HTTP roundtrips')
  assert.equal(uploadCalls.length, 1)
  assert.equal(uploadCalls[0].sid, sessionId)
  assert.equal(uploadCalls[0].mediaType, 'image/png')
  assert.equal(uploadCalls[0].name, buildScreenInkAttachmentFilename('ink-snap-777', 'image/png'))

  // beginSubmission received normalized ImageAttachmentRef
  assert.equal(beginCalls.length, 1)
  assert.equal(beginCalls[0].attachments.length, 1)
  assert.equal(beginCalls[0].attachments[0].attachmentId, 'att-img-001')

  // session.prompt received text part with metadata marker + file receipt part (strict dsh schema)
  assert.equal(promptCalls.length, 1)
  assert.equal(promptCalls[0].parts.length, 2)
  assert.equal(promptCalls[0].parts[0].type, 'text')
  assert.deepEqual(extractScreenInkMetadataMarkers(promptCalls[0].parts[0].text), [
    {
      snapshotId: 'ink-snap-777',
      source: 'user-capture',
      apps: ['Prism'],
      capturedAt: '2026-12-19T15:00:00.000Z',
      strokeCount: 2,
    },
  ])
  assert.deepEqual(promptCalls[0].parts[1], { type: 'file', receiptId: 'rcpt-img-001' })

  observer.release()
})
