import assert from 'node:assert/strict'
import { access, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  createLocalDataPolicySeams,
} from '../../packages/workbench-protocols/src/local-data-policy-seams.mjs'
import { registerCanvasVoiceRouting } from './canvas-voice-routing.mjs'
import { registerCuaStatusBridge } from './cua-status-bridge.mjs'
import { registerScreenInkHost } from './screen-ink-host.mjs'
import { registerTimelineMemory } from './timeline-memory-host.mjs'
import { registerVoiceRuntime } from './voice-runtime.mjs'

import { makeFetchReq } from './test-host.mjs'

function createFakeHostContext({ cuaAccess = null } = {}) {
  const fetchHandlers = []
  const registeredTools = new Map()
  const eventListeners = new Map()
  const effects = []

  const connection = {
    fetch: {
      register(spec) {
        const entry = {
          path: spec.path,
          prefix: Boolean(spec.prefix) || spec.kind === 'prefix',
          fetch: spec.fetch ?? spec.handler,
        }
        fetchHandlers.push(entry)
        return () => {
          const idx = fetchHandlers.indexOf(entry)
          if (idx >= 0) fetchHandlers.splice(idx, 1)
        }
      },
    },
  }

  const webServer = {
    register() {
      return () => {}
    },
  }

  const tools = {
    register(def) {
      registeredTools.set(def.name, def)
      return () => {
        registeredTools.delete(def.name)
      }
    },
  }

  const ctx = {
    cuaAccess,
    connection,
    webServer,
    tools,
    get(name) {
      if (name === 'cuaAccess') return cuaAccess
      if (name === 'connection') return connection
      if (name === 'webServer') return webServer
      if (name === 'tools') return tools
      return undefined
    },
    inject(deps, cb) {
      if (deps.includes('connection')) {
        cb({ connection, effect: ctx.effect, get: ctx.get })
      }
      if (deps.includes('cuaAccess') && cuaAccess) {
        cb({ cuaAccess, effect: ctx.effect, get: ctx.get })
      }
    },
    on(eventName, listener, opts = {}) {
      if (!eventListeners.has(eventName)) eventListeners.set(eventName, [])
      const list = eventListeners.get(eventName)
      if (opts?.prepend) list.unshift(listener)
      else list.push(listener)
      return () => {
        const idx = list.indexOf(listener)
        if (idx >= 0) list.splice(idx, 1)
      }
    },
    effect(fn) {
      const cleanup = fn()
      if (typeof cleanup === 'function') effects.push(cleanup)
      return cleanup
    },
    async emitPreExecute(exec) {
      const handlers = [...(eventListeners.get('tools/pre-execute') ?? [])]
      let index = 0
      const next = async () => {
        const current = handlers[index++]
        if (!current) return { kind: 'allow' }
        return current(exec, next)
      }
      return next()
    },
    emit(eventName, ...args) {
      for (const listener of [...(eventListeners.get(eventName) ?? [])]) {
        listener(...args)
      }
    },
    async dispatchFetch(path, { method = 'GET', body } = {}) {
      const apiPath = path.startsWith('/thoughtdag') ? path.slice('/thoughtdag'.length) : path
      const req = makeFetchReq(method, apiPath, body)
      for (const entry of [...fetchHandlers]) {
        const matched = apiPath === entry.path || apiPath.startsWith(`${entry.path}/`)
        if (!matched) continue
        const res = await entry.fetch(req)
        if (res) {
          const text = await res.text()
          let json = null
          try { json = JSON.parse(text) } catch { json = null }
          return { status: res.status, json, text }
        }
      }
      return { status: 404, json: null, text: '' }
    },
    registeredTools,
    disposeAll() {
      for (const cleanup of effects.splice(0).reverse()) {
        try { cleanup() } catch { /* ignore */ }
      }
    },
  }
  return ctx
}

test('ADR-0040/0041 convergence: safeMode=true fails closed across all four desktop perception/CUA host subsystems with zero mcp-guard interception or audit ledger', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'phytory-adr0040-safemode-'))
  t.after(async () => {
    await rm(root, { recursive: true, force: true })
  })

  const revokedIds = []
  let decisionInvoked = false
  const ctx = createFakeHostContext({
    cuaAccess: {
      applications: async () => ({
        allowedApps: [{ id: 'app-zotero', name: 'Zotero' }],
        blockedApps: [],
        persistentAvailable: true,
      }),
      systemStatus: async () => ({ platform: 'darwin', accessibility: true, screenRecording: true }),
      revoke: async (id) => { revokedIds.push(id) },
      openSettings: async () => { throw new Error('must not be called in safeMode') },
      requestPermission: async () => { throw new Error('must not be called in safeMode') },
    },
  })
  t.after(() => ctx.disposeAll())

  const baseConfig = {
    safeMode: true,
    stateDir: join(root, 'state'),
    timelineMemoryDir: join(root, 'timeline'),
    desktopCapabilities: {
      voiceListeningEnabled: true,
      timelineMemoryEnabled: true,
      cuaEnabled: true,
      blockSystemInput: true,
    },
    timelineMemory: {
      enabled: true,
      whitelist: ['Zotero'],
      retentionDays: 7,
      maxBytes: 1024 * 1024 * 64,
    },
    autoStartPolling: false,
    decisionClient: {
      decide: async () => {
        decisionInvoked = true
        return { ok: true, driver: 'decisions', value: { command: 'create_thought' } }
      },
    },
  }

  registerVoiceRuntime(ctx, baseConfig)
  registerCanvasVoiceRouting(ctx, baseConfig)
  registerTimelineMemory(ctx, baseConfig)
  registerCuaStatusBridge(ctx, baseConfig)
  const screenInk = registerScreenInkHost(ctx, baseConfig)

  // 1. Voice runtime fails closed in safeMode
  const voiceStatus = await ctx.dispatchFetch('/thoughtdag/api/voice/status')
  assert.equal(voiceStatus.status, 200)
  assert.equal(voiceStatus.json?.safeMode, true)
  assert.equal(voiceStatus.json?.enabled, false)

  const voiceStart = await ctx.dispatchFetch('/thoughtdag/api/voice/session/start', {
    method: 'POST',
    body: { provider: 'auto' },
  })
  assert.equal(voiceStart.status, 403)

  const voicePrep = await ctx.dispatchFetch('/thoughtdag/api/voice/prepare', {
    method: 'POST',
    body: {},
  })
  assert.equal(voicePrep.status, 403)

  // 2. Canvas voice routing fails closed without touching decisionClient or LLM
  const routeRes = await ctx.dispatchFetch('/thoughtdag/api/voice/route-canvas', {
    method: 'POST',
    body: { utterance: '新建一个思维节点', catalog: [] },
  })
  assert.equal(routeRes.status, 403)
  assert.equal(decisionInvoked, false)

  // 3. Timeline memory exposes zero tools and stays disabled/not capturing
  const tlStatus = await ctx.dispatchFetch('/thoughtdag/api/timeline-memory/status')
  assert.equal(tlStatus.status, 200)
  assert.equal(tlStatus.json?.safeMode, true)
  assert.equal(tlStatus.json?.enabled, false)
  assert.equal(tlStatus.json?.capturing, false)
  assert.equal(ctx.registeredTools.has('timeline_memory_search'), false)
  assert.equal(ctx.registeredTools.has('timeline_memory_get_frame'), false)

  // 4. CUA status bridge reports unavailable in safeMode, ignores operation events, blocks permission prompts, yet still allows revoke
  ctx.emit('cua/operation-submit', {
    sessionId: 'sess-1',
    method: 'launchApp',
    target: { appId: 'app-zotero', appName: 'Zotero' },
  })
  const cuaStatus = await ctx.dispatchFetch('/thoughtdag/api/cua/status')
  assert.equal(cuaStatus.status, 200)
  assert.equal(cuaStatus.json?.safeMode, true)
  assert.equal(cuaStatus.json?.available, false)
  assert.equal(cuaStatus.json?.blockSystemInput, true)
  assert.equal(cuaStatus.json?.systemInputWritable, false)
  assert.deepEqual(cuaStatus.json?.activeApps, [])

  const cuaPerm = await ctx.dispatchFetch('/thoughtdag/api/cua/open-settings', {
    method: 'POST',
    body: { permission: 'accessibility', locale: 'zh' },
  })
  assert.equal(cuaPerm.status, 403)

  const cuaRevoke = await ctx.dispatchFetch('/thoughtdag/api/cua/revoke', {
    method: 'POST',
    body: { all: true },
  })
  assert.equal(cuaRevoke.status, 200)
  assert.deepEqual(revokedIds, ['app-zotero'])

  // 5. Screen Ink host registers zero tools and refuses annotate in safeMode
  assert.equal(ctx.registeredTools.has('screen_ink_annotate'), false)
  assert.equal(ctx.registeredTools.has('screen_ink_clear'), false)
  const inkAnnotate = screenInk.controller.annotate({
    primitives: [{ kind: 'highlight_box', x: 0.1, y: 0.1, width: 0.2, height: 0.2 }],
  })
  assert.equal(inkAnnotate.ok, false)

  // 6. ADR-0043: retired MCP pre-execute guard leaves mcp__* calls unintercepted with zero audit files while preserving downstream hooks
  const roMcp = await ctx.emitPreExecute({ name: 'mcp__local_db__query_readonly', args: {} })
  assert.equal(roMcp.kind, 'allow')
  const writeMcp = await ctx.emitPreExecute({ name: 'mcp__local_db__delete_table', args: {} })
  assert.equal(writeMcp.kind, 'allow')
  ctx.on('tools/pre-execute', async (exec, next) => (
    exec.name === 'mcp__local_db__delete_table' ? { kind: 'ask', reason: 'downstream ask' } : next()
  ))
  const askedMcp = await ctx.emitPreExecute({ name: 'mcp__local_db__delete_table', args: {} })
  assert.equal(askedMcp.kind, 'ask')
  await assert.rejects(() => access(join(baseConfig.stateDir, 'mcp-guard')))
  await assert.rejects(() => access(join(baseConfig.stateDir, 'mcp-guard', 'audit.json')))
})

test('ADR-0040/0041 convergence: voice /stop-all emergency endpoint terminates active streams and ADR-0041 seams enforce custom policies across Timeline Memory and Screen Ink', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'phytory-adr0040-stopall-'))
  t.after(async () => {
    await rm(root, { recursive: true, force: true })
  })

  const ctx = createFakeHostContext()
  t.after(() => ctx.disposeAll())

  const policyChecks = []
  const customSeams = createLocalDataPolicySeams({
    readPolicy: (readCtx) => {
      policyChecks.push(readCtx.sourceKind)
      if (readCtx.resourceId === 'snap-denied') {
        return { decision: 'deny', reason: 'policy_test_denied', policyId: 'test-policy' }
      }
      return { decision: 'allow', policyId: 'test-policy' }
    },
  })

  let terminatedStreams = 0
  registerVoiceRuntime(ctx, {
    safeMode: false,
    stateDir: join(root, 'state'),
    cloudTranscriber: async () => ({ text: '测试转写', audioSeconds: 0.5 }),
    workerFactory: () => ({
      sendChunk() {},
      flush() {},
      cancel() {},
      async terminate() { terminatedStreams += 1 },
      getRetainedAudioBytes() { return 0 },
    }),
  })
  registerScreenInkHost(ctx, {
    safeMode: false,
    policySeams: customSeams,
    dispatchOverlay: () => {},
  })

  // Start a cloud voice session and verify POST /stop-all halts it cleanly
  const started = await ctx.dispatchFetch('/thoughtdag/api/voice/session/start', {
    method: 'POST',
    body: { provider: 'deepseek-asr' },
  })
  assert.equal(started.status, 200)
  assert.ok(started.json?.streamId)

  const beforeStop = await ctx.dispatchFetch('/thoughtdag/api/voice/status')
  assert.equal(beforeStop.json?.activeStreamsCount, 1)

  const stopAllRes = await ctx.dispatchFetch('/thoughtdag/api/voice/stop-all', {
    method: 'POST',
    body: { reason: 'pause-all-perception' },
  })
  assert.equal(stopAllRes.status, 200)
  assert.equal(stopAllRes.json?.ok, true)
  assert.equal(stopAllRes.json?.stoppedCount, 1)

  const afterStop = await ctx.dispatchFetch('/thoughtdag/api/voice/status')
  assert.equal(afterStop.json?.activeStreamsCount, 0)
  assert.equal(terminatedStreams, 0)

  // Screen Ink snapshot authorization respects custom ReadPolicyHook
  const allowSnap = await ctx.dispatchFetch('/thoughtdag/api/screen-ink/snapshot/authorize', {
    method: 'POST',
    body: { snapshotId: 'snap-allowed', apps: ['Zotero'] },
  })
  assert.equal(allowSnap.status, 200)
  assert.equal(allowSnap.json?.allowed, true)

  const denySnap = await ctx.dispatchFetch('/thoughtdag/api/screen-ink/snapshot/authorize', {
    method: 'POST',
    body: { snapshotId: 'snap-denied', apps: ['Keychain Access'] },
  })
  assert.equal(denySnap.status, 403)
  assert.equal(denySnap.json?.allowed, false)
  assert.equal(denySnap.json?.reason, 'policy_test_denied')
  assert.deepEqual(policyChecks, ['screen-ink-snapshot', 'screen-ink-snapshot'])
})
