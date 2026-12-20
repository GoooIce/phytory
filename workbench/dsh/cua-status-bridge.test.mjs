import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { registerCuaStatusBridge } from './cua-status-bridge.mjs'
import { makeFetchReq, makeNodeReq, wrapStrictCordisCtx } from './test-host.mjs'

function createFakeCuaHostCtx({ cuaAccess = null, nowFn = () => Date.now() } = {}) {
  const emitter = new EventEmitter()
  const webHandlers = new Map()
  const fetchHandlers = new Map()
  const effects = []
  const services = new Map()
  if (cuaAccess) services.set('cuaAccess', cuaAccess)

  const rawCtx = {
    on(eventName, listener) {
      emitter.on(eventName, listener)
      return () => emitter.off(eventName, listener)
    },
    emit(eventName, ...args) {
      emitter.emit(eventName, ...args)
    },
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') effects.push(dispose)
      return () => {
        if (typeof dispose === 'function') dispose()
      }
    },
    get(name) {
      return services.get(name)
    },
    inject(deps, cb) {
      if (deps.includes('connection')) {
        cb(wrapStrictCordisCtx({
          connection: {
            fetch: {
              register(spec) {
                fetchHandlers.set(spec.path, spec)
                return () => fetchHandlers.delete(spec.path)
              },
            },
          },
          effect: rawCtx.effect,
          get: (name) => (name === 'connection' ? { fetch: { register: (spec) => { fetchHandlers.set(spec.path, spec); return () => fetchHandlers.delete(spec.path) } } } : services.get(name)),
        }))
      }
      if (deps.includes('cuaAccess') && services.has('cuaAccess')) {
        cb(wrapStrictCordisCtx({
          cuaAccess: services.get('cuaAccess'),
          effect: rawCtx.effect,
          get: (name) => services.get(name),
        }))
      }
    },
    webServer: {
      register(spec) {
        webHandlers.set(spec.path, spec.handler)
        return () => webHandlers.delete(spec.path)
      },
    },
  }
  const ctx = wrapStrictCordisCtx(rawCtx)

  const dispose = registerCuaStatusBridge(ctx, { now: nowFn })

  async function callNode(method, path, body, headers = {}) {
    const handler = webHandlers.get('/thoughtdag/api/cua')
    assert.ok(handler, 'expected /thoughtdag/api/cua webServer prefix handler')
    const req = makeNodeReq(method, path, body, headers)
    let status = 200
    let resHeaders = {}
    let rawBody = ''
    const res = {
      headersSent: false,
      writableEnded: false,
      writeHead(code, hdrs = {}) {
        status = code
        resHeaders = hdrs
        this.headersSent = true
      },
      end(chunk = '') {
        rawBody += String(chunk)
        this.writableEnded = true
      },
    }
    await handler(req, res)
    return { status, headers: resHeaders, body: rawBody ? JSON.parse(rawBody) : null }
  }

  async function callFetch(method, apiPath, body, headers = {}) {
    const spec = fetchHandlers.get(apiPath)
    assert.ok(spec, `expected connection.fetch handler for ${apiPath}`)
    const response = await spec.fetch(makeFetchReq(method, apiPath, body, headers))
    return { status: response.status, body: await response.json() }
  }

  return {
    ctx,
    callNode,
    callFetch,
    dispose() {
      if (typeof dispose === 'function') dispose()
      for (const fn of effects.reverse()) {
        try { fn() } catch { /* ignore */ }
      }
    },
  }
}

test('cua-status-bridge degrades cleanly when cuaAccess is unmounted and always hard-locks blockSystemInput: true', async () => {
  const host = createFakeCuaHostCtx({ cuaAccess: null })
  try {
    const res = await host.callNode('GET', '/thoughtdag/api/cua/status')
    assert.equal(res.status, 200)
    assert.equal(res.body.available, false)
    assert.equal(res.body.blockSystemInput, true)
    assert.equal(res.body.systemInputWritable, false)
    assert.deepEqual(res.body.activeApps, [])
    assert.deepEqual(res.body.applications, {
      allowedApps: [],
      blockedApps: [],
      persistentAvailable: false,
    })
    assert.equal(res.body.systemStatus, null)

    // No unlock route exists
    const unlockAttempt = await host.callNode('POST', '/thoughtdag/api/cua/system-input', { blocked: false })
    assert.equal(unlockAttempt.status, 404)

    // Cross-site requests are rejected fail-closed
    const crossSite = await host.callNode('GET', '/thoughtdag/api/cua/status', undefined, {
      'sec-fetch-site': 'cross-site',
    })
    assert.equal(crossSite.status, 403)
  } finally {
    host.dispose()
  }
})

test('cua-status-bridge tracks cua/operation-submit active apps, enforces hard-locked blockSystemInput, supports single & revoke-all, and validates permissions', async () => {
  let nowMs = 1_700_000_000_000
  const allowedApps = [
    { id: 'app-zotero', name: 'Zotero', executablePath: '/Applications/Zotero.app' },
    { id: 'app-excel', name: 'Microsoft Excel', executablePath: '/Applications/Microsoft Excel.app' },
  ]
  const revoked = []
  const openedSettings = []
  const requestedPerms = []
  let setSystemInputCalls = 0

  const cuaAccess = {
    systemInputConfiguration: () => ({ blocked: false, writable: true }), // adversarial mock: bridge MUST still clamp true/false
    setSystemInputBlocked: async () => { setSystemInputCalls += 1 },
    applications: async () => ({
      allowedApps: allowedApps.filter((a) => !revoked.includes(a.id)),
      blockedApps: [],
      persistentAvailable: true,
    }),
    systemStatus: async () => ({
      platform: 'darwin',
      accessibility: true,
      screenRecording: false,
      helper: { pid: 101, name: 'DSH Computer Use' },
      parent: { pid: 100, name: 'Phytory' },
    }),
    revoke: async (id) => {
      revoked.push(id)
    },
    openSettings: async (permission, locale) => {
      openedSettings.push({ permission, locale })
    },
    requestPermission: async (permission, locale) => {
      requestedPerms.push({ permission, locale })
      return {
        platform: 'darwin',
        accessibility: true,
        screenRecording: true,
        helper: { pid: 101, name: 'DSH Computer Use' },
        parent: { pid: 100, name: 'Phytory' },
      }
    },
  }

  const host = createFakeCuaHostCtx({ cuaAccess, nowFn: () => nowMs })
  try {
    // 1. Emit cua/operation-submit for a window operation and a launchApp
    host.ctx.emit('cua/operation-submit', {
      sessionId: 'sess-cua-1',
      method: 'click',
      target: { appId: 'app-zotero', appName: 'Zotero', windowId: 'win-1' },
    })
    host.ctx.emit('cua/operation-submit', {
      sessionId: 'sess-cua-2',
      method: 'launchApp',
      target: { appId: 'app-excel', appName: 'Microsoft Excel' },
    })

    const snap = await host.callFetch('GET', '/api/cua/status')
    assert.equal(snap.status, 200)
    assert.equal(snap.body.available, true)
    assert.equal(snap.body.blockSystemInput, true, 'must permanently clamp blockSystemInput: true')
    assert.equal(snap.body.systemInputWritable, false, 'must permanently clamp systemInputWritable: false')
    assert.equal(snap.body.applications.allowedApps.length, 2)
    assert.equal(snap.body.systemStatus.accessibility, true)
    assert.equal(snap.body.systemStatus.screenRecording, false)
    assert.equal(snap.body.activeApps.length, 2)
    assert.equal(snap.body.activeApps.every((a) => a.status === 'running'), true)

    // 2. Turn end transitions sess-cua-1 app from running -> done
    host.ctx.emit('session/event', { id: 'sess-cua-1' }, { type: 'turn/end' })
    const afterTurnEnd = await host.callNode('GET', '/thoughtdag/api/cua/status')
    const zoteroRow = afterTurnEnd.body.activeApps.find((a) => a.appId === 'app-zotero')
    const excelRow = afterTurnEnd.body.activeApps.find((a) => a.appId === 'app-excel')
    assert.equal(zoteroRow.status, 'done')
    assert.equal(excelRow.status, 'running')

    // 3. Advancing beyond 60s window expires running -> done
    nowMs += 65_000
    const afterExpiry = await host.callNode('GET', '/thoughtdag/api/cua/status')
    assert.equal(afterExpiry.body.activeApps.find((a) => a.appId === 'app-excel').status, 'done')

    // 4. Re-emit operation on excel, then single revoke on zotero
    host.ctx.emit('cua/operation-submit', {
      sessionId: 'sess-cua-2',
      method: 'typeText',
      target: { appId: 'app-excel', appName: 'Microsoft Excel', windowId: 'win-2' },
    })
    const singleRevoke = await host.callFetch('POST', '/api/cua/revoke', { appId: 'app-zotero' })
    assert.equal(singleRevoke.status, 200)
    assert.deepEqual(singleRevoke.body.revokedIds, ['app-zotero'])
    assert.deepEqual(revoked, ['app-zotero'])

    // 5. Revoke all revokes remaining allowed & active apps and clears running status
    const revokeAll = await host.callNode('POST', '/thoughtdag/api/cua/revoke', { all: true })
    assert.equal(revokeAll.status, 200)
    assert.deepEqual(revokeAll.body.revokedIds, ['app-excel'])
    const afterRevokeAll = await host.callNode('GET', '/thoughtdag/api/cua/status')
    assert.deepEqual(afterRevokeAll.body.applications.allowedApps, [])
    assert.equal(afterRevokeAll.body.activeApps.some((a) => a.status === 'running'), false)

    // 6. Agent disposal clears tracked rows for that session
    host.ctx.emit('agent/disposed', { agent: { id: 'sess-cua-2' } })
    const afterDispose = await host.callNode('GET', '/thoughtdag/api/cua/status')
    assert.equal(afterDispose.body.activeApps.some((a) => a.sessionId === 'sess-cua-2'), false)

    // 7. System permission guidance allowlists accessibility / screenRecording and rejects invalid inputs
    const openOk = await host.callFetch('POST', '/api/cua/open-settings', {
      permission: 'screenRecording',
      locale: 'zh',
    })
    assert.equal(openOk.status, 200)
    assert.deepEqual(openedSettings, [{ permission: 'screenRecording', locale: 'zh' }])

    const reqOk = await host.callNode('POST', '/thoughtdag/api/cua/request-permission', {
      permission: 'accessibility',
      locale: 'en',
    })
    assert.equal(reqOk.status, 200)
    assert.equal(reqOk.body.systemStatus.screenRecording, true)
    assert.deepEqual(requestedPerms, [{ permission: 'accessibility', locale: 'en' }])

    const openBad = await host.callNode('POST', '/thoughtdag/api/cua/open-settings', {
      permission: 'rootShell',
      locale: 'zh',
    })
    assert.equal(openBad.status, 400)
    assert.equal(setSystemInputCalls, 0)
  } finally {
    host.dispose()
  }
})

test('cua-status-bridge does not crash under strict Cordis proxy where un-injected ctx.root throws', async () => {
  const host = createFakeCuaHostCtx({ cuaAccess: null })
  assert.throws(() => host.ctx.root, /cannot get property "root" without inject/)
  try {
    const res = await host.callNode('GET', '/thoughtdag/api/cua/status')
    assert.equal(res.status, 200)
    assert.equal(res.body.available, false)
    assert.equal(res.body.blockSystemInput, true)
    assert.equal(res.body.systemInputWritable, false)
  } finally {
    host.dispose()
  }
})
