import test from 'node:test'
import assert from 'node:assert/strict'

import { createFloatingPopover } from './client-src/floating-popover.mjs'
import {
  buildAuthorizeUrlWithTheme,
  createModelConnectionComponents,
  createModelConnectionController,
  isMagpieKeySharedWithSibling,
  mergeMagpieModels,
  normalizeMagpieBaseUrl,
  parseManualModelIds,
  resolveAccountCallbackOrigin,
  validateMagpieApiKey,
} from './client-src/model-connection.mjs'
import { WORKBENCH_LOCALE_DICTS } from './client-src/sidebar-shell.mjs'
import { clientCssText, createTestReact, findOne, textOf } from './client-test-helpers.mjs'

test('model-connection pure validators: URL, API key, manual IDs, tuning-preserving merge, loopback origin, sibling key check', () => {
  assert.equal(normalizeMagpieBaseUrl(' http://127.0.0.1:3425/v1 '), 'http://127.0.0.1:3425/v1')
  assert.equal(normalizeMagpieBaseUrl('https://relay.example.com/v1'), 'https://relay.example.com/v1')
  assert.equal(normalizeMagpieBaseUrl('ftp://example.com'), null)
  assert.equal(normalizeMagpieBaseUrl(''), null)

  assert.deepEqual(validateMagpieApiKey('sk-valid-123'), { ok: true, value: 'sk-valid-123' })
  assert.equal(validateMagpieApiKey('').empty, true)
  assert.equal(validateMagpieApiKey('sk with space').ok, false)
  assert.equal(validateMagpieApiKey('"sk-quoted"').ok, false)
  assert.equal(validateMagpieApiKey('MAGPIE_API_KEY=sk-123').ok, false)

  assert.deepEqual(parseManualModelIds('m1, m2\nm1, m3'), ['m1', 'm2', 'm3'])

  const merged = mergeMagpieModels({
    discovered: [
      { id: 'group/never-stuck', name: 'Never Stuck', contextWindow: 128000, inputModalities: ['text', 'image'] },
      { id: 'auto/glm-5.3', name: 'GLM 5.3' },
    ],
    existingModels: [
      { id: 'group/never-stuck', name: '永不卡住', reasoningEfforts: { high: 'high' } },
    ],
  })
  assert.deepEqual(merged[0].reasoningEfforts, { high: 'high' })
  assert.equal(merged[0].name, '永不卡住')
  assert.equal(merged[0].contextWindow, 128000)
  assert.equal(merged[1].id, 'auto/glm-5.3')

  const manualMerged = mergeMagpieModels({
    existingModels: [{ id: 'm-a', reasoningEfforts: { low: 'low' } }],
    manualIds: ['m-a', 'm-b'],
  })
  assert.deepEqual(manualMerged, [{ id: 'm-a', reasoningEfforts: { low: 'low' } }, { id: 'm-b' }])

  assert.equal(
    resolveAccountCallbackOrigin({ streamBaseUrl: 'http://127.0.0.1:45678/stream', locationOrigin: 'phytory-app://app' }),
    'http://127.0.0.1:45678',
  )
  assert.equal(
    resolveAccountCallbackOrigin({ streamBaseUrl: 'https://remote.example/stream', locationOrigin: 'http://127.0.0.1:3080' }),
    'http://127.0.0.1:3080',
  )
  assert.equal(
    buildAuthorizeUrlWithTheme('https://platform.deepseek.com/dsh/authorize?state=abc', 'dark'),
    'https://platform.deepseek.com/dsh/authorize?state=abc&theme=dark',
  )

  assert.equal(
    isMagpieKeySharedWithSibling(
      { magpie: { apiKeyEnv: 'MAGPIE_GATEWAY_KEY' }, 'magpie-responses': { apiKeyEnv: 'MAGPIE_GATEWAY_KEY' } },
      'MAGPIE_GATEWAY_KEY',
    ),
    true,
  )
  assert.equal(isMagpieKeySharedWithSibling({ magpie: { apiKeyEnv: 'MAGPIE_API_KEY' } }, 'MAGPIE_API_KEY'), false)
})

test('ADR-0014 Model Connection: Layout A launcher, Magpie discovery/fallback/tuning preservation, disconnect, Desktop loopback OAuth, and onboarding', async t => {
  const flush = async (rounds = 6) => {
    for (let i = 0; i < rounds; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
  }

  function setupModelConnectionHarness(options = {}) {
    const { React, mount } = createTestReact()
    const windowOpenCalls = []
    const mutatedSettings = []
    const credentialSets = []
    const credentialUnsets = []
    const discoverRequests = []
    const accountCalls = []
    const emittedChanges = []
    let settingsRevision = 1
    let defaultRevision = 1
    const providers = structuredClone(options.initialProviders ?? {})
    const creds = new Map(Object.entries(options.initialCredentials ?? {}))
    const discoverImpl = options.discoverImpl ?? (async () => ({
      ok: true,
      value: [
        { id: 'group/never-stuck', name: 'Never Stuck', contextWindow: 262144, maxTokens: 65536, inputModalities: ['text', 'image'] },
        { id: 'auto/glm-5.3', name: 'GLM 5.3' },
      ],
    }))
    let accountView = structuredClone(options.initialAccountView ?? {
      status: 'signed-out',
      links: { usageUrl: 'https://platform.deepseek.com', topUpUrl: 'https://platform.deepseek.com/top_up' },
      attempt: null,
    })
    let catalogGroups = structuredClone(options.initialCatalogGroups ?? [])

    const remoteSettings = {
      async describe() {
        return {
          ok: true,
          value: {
            writable: true,
            hasDocument: true,
            namespaces: [
              { ns: 'llm-pi-ai', value: { providers: structuredClone(providers) }, revision: settingsRevision },
              { ns: 'agent-default-model', value: { provider: 'deepseek-official', model: 'deepseek-flash' }, revision: defaultRevision },
            ],
          },
        }
      },
      async mutate(ns, ops, expectedRevision) {
        mutatedSettings.push({ ns, ops: structuredClone(ops), expectedRevision })
        if (ns === 'llm-pi-ai') {
          settingsRevision += 1
          for (const op of ops) {
            if (op.op === 'set' && op.path[0] === 'providers' && op.path[1]) {
              providers[op.path[1]] = structuredClone(op.value)
              catalogGroups = [{ id: op.path[1], name: op.value.displayName || op.path[1], models: op.value.models }]
            } else if (op.op === 'unset' && op.path[0] === 'providers' && op.path[1]) {
              delete providers[op.path[1]]
              catalogGroups = catalogGroups.filter(g => g.id !== op.path[1])
            }
          }
          return { ok: true, value: { ns, revision: settingsRevision } }
        }
        if (ns === 'agent-default-model') {
          defaultRevision += 1
          return { ok: true, value: { ns, revision: defaultRevision } }
        }
        return { ok: true, value: { ns, revision: 1 } }
      },
    }
    const remoteCredentials = {
      async describe(refs) {
        const out = {}
        for (const ref of refs) out[ref] = { configured: creds.has(ref), writable: true }
        return { ok: true, value: out }
      },
      async set(ref, value) {
        credentialSets.push({ ref, value })
        creds.set(ref, value)
        return { ok: true }
      },
      async unset(ref) {
        credentialUnsets.push(ref)
        creds.delete(ref)
        return { ok: true }
      },
    }
    const remoteLlm = {
      async discoverModels(ns, req) {
        discoverRequests.push({ ns, req: structuredClone(req) })
        return discoverImpl(ns, req)
      },
    }
    const remoteAccount = {
      async getState() { return { ok: true, value: structuredClone(accountView) } },
      async getProfile() { return { ok: true, value: { status: 'ready', value: { id: 'u1', name: 'Dr. Lin', contact: '138****0000' } } } },
      async startSignIn(clientMeta, callbackOrigin, loginSource) {
        accountCalls.push({ op: 'startSignIn', clientMeta, callbackOrigin, loginSource })
        accountView = {
          ...accountView,
          attempt: { id: 'att-1', phase: 'waiting-browser', authorizeUrl: 'https://platform.deepseek.com/dsh/authorize?state=abc' },
        }
        return { ok: true, value: structuredClone(accountView) }
      },
      async cancelSignIn(id) {
        accountCalls.push({ op: 'cancelSignIn', id })
        accountView = { ...accountView, attempt: { id, phase: 'cancelled' } }
        return { ok: true, value: structuredClone(accountView) }
      },
      async hasRunningAccountTasks() { return { ok: true, value: false } },
      async signOut() {
        accountCalls.push({ op: 'signOut' })
        accountView = { ...accountView, status: 'signed-out', attempt: null }
        return { ok: true, value: structuredClone(accountView) }
      },
    }

    const controller = createModelConnectionController({
      getRemoteSettings: () => remoteSettings,
      getRemoteCredentials: () => remoteCredentials,
      getRemoteLlm: () => remoteLlm,
      getRemoteAccount: () => remoteAccount,
      getRemoteSession: () => ({ initializeDefaultModel: async () => ({ ok: true }) }),
      getModelCatalog: async () => ({
        models: catalogGroups.flatMap(g => g.models.map(m => ({ id: `${g.id}::${m.id}` }))),
      }),
      getActiveLocale: () => 'zh-CN',
      getColorScheme: () => 'light',
      isDesktop: () => Boolean(options.desktop),
      resolveCallbackOrigin: () => resolveAccountCallbackOrigin({
        streamBaseUrl: options.streamBaseUrl ?? null,
        locationOrigin: options.location?.origin ?? 'http://127.0.0.1:3080',
      }),
      openExternalWindow: (url, target, features) => {
        windowOpenCalls.push({ url, target, features })
        return null
      },
      emitChanged: () => { emittedChanges.push(true) },
    })
    void controller.refresh()
    t.after(() => controller.dispose())

    const components = createModelConnectionComponents({
      React,
      controller,
      BrandMark: () => React.createElement('span', { 'data-phytory-mark': '' }),
      tWorkbench: k => k,
      env: {
        doc: { addEventListener() {}, removeEventListener() {} },
        getColorScheme: () => 'light',
        openExternalWindow: (url, target, features) => {
          windowOpenCalls.push({ url, target, features })
          return null
        },
      },
    })

    return {
      React, mount, controller, components, providers, creds,
      windowOpenCalls, mutatedSettings, credentialSets, credentialUnsets,
      discoverRequests, accountCalls, emittedChanges,
    }
  }

  // Scenario 1: Fresh Desktop -> Magpie connect + auto-default + write-only key + Desktop loopback OAuth
  const h1 = setupModelConnectionHarness({
    desktop: true,
    streamBaseUrl: 'http://127.0.0.1:45678',
    location: { protocol: 'phytory-app:', origin: 'phytory-app://app' },
  })
  const view = h1.mount(() => h1.React.createElement(h1.components.PhytoryModelConnectionLauncher, { wide: true, t: k => k }))
  await flush()

  const unconfiguredBtn = findOne(view.tree(), n => n.props?.['data-phytory-mc-trigger'] === 'unconfigured')
  assert.ok(unconfiguredBtn, 'unconfigured state must render direct connect trigger')
  unconfiguredBtn.props.onClick()
  await flush()

  const dialog = findOne(view.tree(), n => 'data-phytory-model-connection-dialog' in n.props)
  assert.ok(dialog && dialog.props['data-phytory-mc-tab'] === 'magpie')

  findOne(view.tree(), n => 'data-phytory-mc-url' in n.props).props.onChange({ target: { value: 'http://127.0.0.1:3425/v1' } })
  findOne(view.tree(), n => 'data-phytory-mc-key' in n.props).props.onChange({ target: { value: 'sk-magpie-live-test' } })
  await flush()
  await findOne(view.tree(), n => n.tag === 'form').props.onSubmit({ preventDefault() {} })
  await flush(10)

  assert.equal(h1.discoverRequests.length, 1)
  assert.equal(h1.discoverRequests[0].req.baseURL, 'http://127.0.0.1:3425/v1')
  assert.deepEqual(h1.credentialSets, [{ ref: 'MAGPIE_API_KEY', value: 'sk-magpie-live-test' }])
  assert.equal(h1.providers.magpie.models.length, 2)
  const defaultMutation = h1.mutatedSettings.find(m => m.ns === 'agent-default-model')
  assert.ok(defaultMutation)
  assert.deepEqual(defaultMutation.ops[0], { op: 'set', path: ['provider'], value: 'magpie' })
  assert.deepEqual(defaultMutation.ops[1], { op: 'set', path: ['model'], value: 'group/never-stuck' })

  const connectedBtn = findOne(view.tree(), n => n.props?.['data-phytory-mc-trigger'] === 'connected')
  connectedBtn.props.onClick()
  await flush()
  const menu = findOne(view.tree(), n => 'data-phytory-mc-menu' in n.props)
  assert.ok(menu && !/contactUs|联系我们/i.test(textOf(menu)))

  findOne(view.tree(), n => 'data-phytory-mc-menu-deepseek' in n.props).props.onClick()
  await flush()
  findOne(view.tree(), n => 'data-phytory-mc-ds-start' in n.props).props.onClick()
  await flush(10)

  assert.equal(h1.accountCalls[0].op, 'startSignIn')
  assert.equal(h1.accountCalls[0].callbackOrigin, 'http://127.0.0.1:45678')
  assert.equal(h1.windowOpenCalls.length, 1)
  assert.ok(h1.windowOpenCalls[0].url.includes('theme=light'))

  findOne(view.tree(), n => 'data-phytory-mc-close' in n.props).props.onClick()
  await flush()
  assert.equal(h1.accountCalls.at(-1).op, 'cancelSignIn')
  assert.equal(h1.accountCalls.at(-1).id, 'att-1')

  // Scenario 2: Discovery failure auto-expands Advanced options + manual model fallback
  const h2 = setupModelConnectionHarness({
    discoverImpl: async () => ({ ok: false, error: { message: '401 Unauthorized' } }),
  })
  const view2 = h2.mount(() => h2.React.createElement(h2.components.PhytoryModelConnectionLauncher, { wide: true, t: k => k }))
  await flush()
  h2.controller.openModal({ tab: 'magpie' })
  await flush()
  findOne(view2.tree(), n => 'data-phytory-mc-url' in n.props).props.onChange({ target: { value: 'https://relay.example.com/v1' } })
  findOne(view2.tree(), n => 'data-phytory-mc-key' in n.props).props.onChange({ target: { value: 'sk-manual-key' } })
  await flush()
  await findOne(view2.tree(), n => n.tag === 'form').props.onSubmit({ preventDefault() {} })
  await flush(10)

  assert.ok(findOne(view2.tree(), n => 'data-phytory-mc-error' in n.props))
  assert.ok(findOne(view2.tree(), n => 'data-phytory-mc-adv-body' in n.props))
  findOne(view2.tree(), n => 'data-phytory-mc-manual-models' in n.props).props.onChange({ target: { value: 'custom/model-a, custom/model-b' } })
  await flush()
  await findOne(view2.tree(), n => n.tag === 'form').props.onSubmit({ preventDefault() {} })
  await flush(10)
  assert.deepEqual(h2.providers.magpie.models.map(m => m.id), ['custom/model-a', 'custom/model-b'])

  // Scenario 3: Existing Web-style Magpie preserves MAGPIE_GATEWAY_KEY, per-model tuning, onboarding auto-complete, and sibling shared key
  const h3 = setupModelConnectionHarness({
    initialProviders: {
      magpie: {
        displayName: 'Magpie',
        apiKeyEnv: 'MAGPIE_GATEWAY_KEY',
        api: 'openai-completions',
        baseURL: 'http://127.0.0.1:3425/v1',
        streamIdleTimeoutMs: 600000,
        models: [{ id: 'group/never-stuck', name: '永不卡住', reasoningEfforts: { high: 'high', xhigh: 'xhigh' } }],
      },
      'magpie-responses': {
        displayName: 'Magpie · Responses',
        apiKeyEnv: 'MAGPIE_GATEWAY_KEY',
        api: 'openai-responses',
        baseURL: 'http://127.0.0.1:3425/v1',
        models: [{ id: 'auto/gpt-6-luna' }],
      },
    },
    initialCredentials: { MAGPIE_GATEWAY_KEY: 'existing-secret' },
    initialCatalogGroups: [{ id: 'magpie', name: 'Magpie', models: [{ id: 'group/never-stuck' }] }],
  })
  let onboardingCompleted = 0
  const obView3 = h3.mount(() => h3.React.createElement(h3.components.PhytoryModelConnectionOnboarding, {
    explicit: false,
    complete: () => { onboardingCompleted += 1 },
    t: k => k,
  }))
  await flush(8)
  assert.equal(onboardingCompleted, 1)
  assert.equal(obView3.tree(), null)

  const view3 = h3.mount(() => h3.React.createElement(h3.components.PhytoryModelConnectionLauncher, { wide: true, t: k => k }))
  await flush()
  h3.controller.openModal({ tab: 'magpie' })
  await flush()
  await findOne(view3.tree(), n => n.tag === 'form').props.onSubmit({ preventDefault() {} })
  await flush(10)
  assert.equal(h3.credentialSets.length, 0)
  assert.equal(h3.providers.magpie.apiKeyEnv, 'MAGPIE_GATEWAY_KEY')
  assert.equal(h3.providers.magpie.streamIdleTimeoutMs, 600000)
  assert.deepEqual(h3.providers.magpie.models[0].reasoningEfforts, { high: 'high', xhigh: 'xhigh' })
  assert.equal(h3.providers.magpie.models[1].id, 'auto/glm-5.3')

  h3.controller.openModal({ tab: 'magpie' })
  await flush()
  findOne(view3.tree(), n => 'data-phytory-mc-disconnect' in n.props).props.onClick()
  await flush()
  await findOne(view3.tree(), n => 'data-phytory-mc-disconnect-proceed' in n.props).props.onClick()
  await flush(10)
  assert.equal(h3.providers.magpie, undefined)
  assert.equal(h3.credentialUnsets.length, 0)
})

test('DeepSeek sign-out signs out directly when idle and keeps inline boundary confirmation when account tasks are running (ADR-0043 #324)', async t => {
  const flush = async (rounds = 8) => {
    for (let i = 0; i < rounds; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
  }
  const setupAccountHarness = (hasRunningTasks) => {
    let accountView = {
      status: 'credential-stored',
      attempt: null,
    }
    const calls = []
    const { React, mount } = createTestReact()
    const controller = createModelConnectionController({
      getRemoteSettings: () => ({
        getState: async () => ({ ok: true, value: { writable: true, value: {} } }),
        mutate: async () => ({ ok: true, value: { writable: true, value: {} } }),
      }),
      getRemoteCredentials: () => ({}),
      getRemoteLlm: () => ({}),
      getRemoteAccount: () => ({
        getState: async () => ({ ok: true, value: structuredClone(accountView) }),
        getProfile: async () => ({ ok: true, value: { status: 'ready', value: { id: 'u1', name: 'Dr. Lin' } } }),
        hasRunningAccountTasks: async () => {
          calls.push({ op: 'hasRunningAccountTasks' })
          return { ok: true, value: hasRunningTasks() }
        },
        signOut: async () => {
          calls.push({ op: 'signOut' })
          accountView = { status: 'signed-out', attempt: null }
          return { ok: true, value: structuredClone(accountView) }
        },
      }),
      getRemoteSession: () => null,
      getModelCatalog: async () => ({ models: [] }),
      getActiveLocale: () => 'zh-CN',
      getColorScheme: () => 'light',
      isDesktop: () => true,
      openExternalWindow: () => null,
      emitChanged: () => {},
    })
    void controller.refresh()
    t.after(() => controller.dispose())
    const components = createModelConnectionComponents({
      React,
      controller,
      BrandMark: () => React.createElement('span', { 'data-phytory-mark': '' }),
      tWorkbench: k => k,
      env: { doc: { addEventListener() {}, removeEventListener() {} }, getColorScheme: () => 'light', openExternalWindow: () => null },
    })
    return { React, mount, controller, components, calls }
  }

  // 1. Idle state: clicking Sign out signs out immediately without confirmation prompt and closes modal
  const idle = setupAccountHarness(() => false)
  const idleView = idle.mount(() => idle.React.createElement(idle.components.PhytoryModelConnectionLauncher, { wide: true, t: k => k }))
  await flush()
  idle.controller.openModal({ tab: 'deepseek' })
  await flush()
  findOne(idleView.tree(), n => 'data-phytory-mc-ds-signout' in n.props).props.onClick()
  await flush()
  assert.equal(idle.calls.filter(c => c.op === 'hasRunningAccountTasks').length, 1)
  assert.equal(idle.calls.filter(c => c.op === 'signOut').length, 1, 'idle sign-out must execute immediately')
  assert.equal(findOne(idleView.tree(), n => 'data-phytory-mc-ds-signout-confirm' in n.props), null)
  assert.equal(findOne(idleView.tree(), n => 'data-phytory-model-connection-dialog' in n.props), null, 'modal closes after idle sign-out')

  // 2. Active running task: clicking Sign out shows inline boundary confirmation; cancel keeps signed in; proceed signs out
  const running = setupAccountHarness(() => true)
  const runningView = running.mount(() => running.React.createElement(running.components.PhytoryModelConnectionLauncher, { wide: true, t: k => k }))
  await flush()
  running.controller.openModal({ tab: 'deepseek' })
  await flush()
  findOne(runningView.tree(), n => 'data-phytory-mc-ds-signout' in n.props).props.onClick()
  await flush()
  assert.equal(running.calls.filter(c => c.op === 'signOut').length, 0, 'running sign-out must wait for boundary confirmation')
  const prompt = findOne(runningView.tree(), n => 'data-phytory-mc-ds-signout-confirm' in n.props)
  assert.ok(prompt, 'running sign-out must show inline boundary confirmation')
  assert.match(textOf(prompt), /mcDsSignOutRunning/)

  // Cancel keeps user signed in and dismisses confirmation
  const cancelBtn = findOne(prompt, n => n.tag === 'button' && !('data-phytory-mc-ds-signout-proceed' in n.props))
  cancelBtn.props.onClick()
  await flush()
  assert.equal(findOne(runningView.tree(), n => 'data-phytory-mc-ds-signout-confirm' in n.props), null)
  assert.equal(running.calls.filter(c => c.op === 'signOut').length, 0)

  // Retry and proceed signs out and closes modal
  findOne(runningView.tree(), n => 'data-phytory-mc-ds-signout' in n.props).props.onClick()
  await flush()
  findOne(runningView.tree(), n => 'data-phytory-mc-ds-signout-proceed' in n.props).props.onClick()
  await flush()
  assert.equal(running.calls.filter(c => c.op === 'signOut').length, 1)
  assert.equal(findOne(runningView.tree(), n => 'data-phytory-model-connection-dialog' in n.props), null)
})

test('Model Connection launcher uses FloatingPopover (unclipped right-end on 56px rail, top-start when wide), crisp key icon, and 宿主高级设置 copy', async t => {
  const flush = async (rounds = 6) => {
    for (let i = 0; i < rounds; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
  }
  let wideFlag = false
  const railAnchorBox = { left: 10, right: 46, top: 716, bottom: 752, width: 36, height: 36 }
  const wideAnchorBox = { left: 12, right: 268, top: 716, bottom: 752, width: 256, height: 36 }
  const { React, mount } = createTestReact({
    onHostNode(node) {
      if (node.props?.['data-phytory-mc-trigger'] === 'connected') {
        node.getBoundingClientRect = () => (wideFlag ? wideAnchorBox : railAnchorBox)
        node.contains = (target) => target === node
      }
    },
  })
  const docListeners = new Map()
  const winListeners = new Map()
  const portalTargets = []
  let activeTheme = 'precision-dark'
  const bodyEl = {
    appendChild() {},
    getAttribute: (k) => (k === 'data-phytory-theme' ? activeTheme : null),
    hasAttribute: (k) => k === 'data-ds-dark-theme' && activeTheme !== 'archival-light',
  }
  const mockDoc = {
    body: bodyEl,
    documentElement: { getAttribute: () => activeTheme, hasAttribute: () => false },
    addEventListener(type, fn) {
      const set = docListeners.get(type) ?? new Set()
      set.add(fn)
      docListeners.set(type, set)
    },
    removeEventListener(type, fn) { docListeners.get(type)?.delete(fn) },
  }
  const mockWin = {
    innerWidth: 1024,
    innerHeight: 768,
    addEventListener(type, fn) {
      const set = winListeners.get(type) ?? new Set()
      set.add(fn)
      winListeners.set(type, set)
    },
    removeEventListener(type, fn) { winListeners.get(type)?.delete(fn) },
  }
  const mockReactDOM = {
    createPortal(node, container) {
      portalTargets.push(container)
      return React.createElement('portal-root', { 'data-portal': 'body' }, node)
    },
  }

  const controller = createModelConnectionController({
    getRemoteSettings: () => ({
      async describe() {
        return {
          ok: true,
          value: {
            writable: true,
            namespaces: [{
              ns: 'llm-pi-ai',
              value: {
                providers: {
                  magpie: {
                    baseURL: 'http://127.0.0.1:3425/v1',
                    api: 'openai-completions',
                    apiKeyEnv: 'MAGPIE_API_KEY',
                    models: [{ id: 'group/never-stuck' }],
                  },
                },
              },
              revision: 1,
            }],
          },
        }
      },
    }),
    getRemoteCredentials: () => ({
      async describe() { return { ok: true, value: { MAGPIE_API_KEY: { configured: true, writable: true } } } },
    }),
    getModelCatalog: async () => ({ models: [{ id: 'magpie::group/never-stuck' }] }),
  })
  await controller.refresh()
  t.after(() => controller.dispose())

  const { FloatingPopover } = createFloatingPopover({
    React,
    ReactDOM: mockReactDOM,
    doc: mockDoc,
    win: mockWin,
  })
  const boundOpenSettingsCalls = []
  let boundHostSettingsFn = null
  const { PhytoryModelConnectionLauncher } = createModelConnectionComponents({
    React,
    controller,
    BrandMark: () => React.createElement('span', { 'data-phytory-mark': '' }),
    FloatingPopover,
    tWorkbench: (k) => WORKBENCH_LOCALE_DICTS.zh[k] ?? k,
    env: {
      doc: mockDoc,
      win: mockWin,
      getColorScheme: () => 'dark',
      bindHostSettings: (fn) => { boundHostSettingsFn = fn },
    },
  })

  // Collapsed 56px rail mode (wide=false)
  const view = mount(() => React.createElement(PhytoryModelConnectionLauncher, {
    wide: wideFlag,
    openSettings(sectionId) { boundOpenSettingsCalls.push(sectionId) },
    t: (k) => WORKBENCH_LOCALE_DICTS.zh[k] ?? k,
  }))
  await flush()
  assert.equal(typeof boundHostSettingsFn, 'function', 'launcher must bind dsh openSettings to host bridge')
  boundHostSettingsFn('mcp')
  assert.deepEqual(boundOpenSettingsCalls, ['mcp'])

  const railTrigger = findOne(view.tree(), n => n.props?.['data-phytory-mc-trigger'] === 'connected')
  assert.ok(railTrigger)

  // Key SVG path on rail button must be crisp and valid (not the malformed legacy path)
  const railKeyPath = findOne(railTrigger, n => n.tag === 'path')
  assert.ok(railKeyPath && typeof railKeyPath.props.d === 'string')
  assert.equal(railKeyPath.props.d.includes('M15 7a4 4 0 1 1-7.75'), false, 'broken legacy key SVG path must be replaced')
  assert.match(railKeyPath.props.d, /a\d+(?:\.\d+)? \d+(?:\.\d+)? 0 1 0/, 'key SVG must have a clean circular bow')

  railTrigger.props.onClick()
  await flush()

  assert.ok(portalTargets.includes(bodyEl), 'Model Connection menu must portal to document.body outside clipping sidebar')
  const railMenu = findOne(view.tree(), n => 'data-phytory-mc-menu' in n.props)
  assert.ok(railMenu)
  assert.equal(railMenu.props['data-placement'], 'right-end')
  assert.equal(railMenu.props['data-phytory-theme'], 'precision-dark')
  assert.equal(railMenu.props['data-ds-dark-theme'], '')
  assert.equal(parseInt(railMenu.props.style.left, 10) >= railAnchorBox.right, true, 'collapsed menu must open to the right of the 56px rail')

  // Host settings copy in zh and en
  assert.equal(WORKBENCH_LOCALE_DICTS.zh.mcMenuHostSettings, '宿主高级设置')
  assert.equal(WORKBENCH_LOCALE_DICTS.en.mcMenuHostSettings, 'Host settings')
  const hostSettingsBtn = findOne(railMenu, n => 'data-phytory-mc-menu-settings' in n.props)
  assert.equal(textOf(hostSettingsBtn), '宿主高级设置')

  // Menu key icon matches the redrawn crisp path
  const menuMagpieBtn = findOne(railMenu, n => 'data-phytory-mc-menu-magpie' in n.props)
  const menuKeyPath = findOne(menuMagpieBtn, n => n.tag === 'path')
  assert.equal(menuKeyPath.props.d, railKeyPath.props.d)

  // Escape closes menu and returns focus to trigger
  view.focusLog.length = 0
  for (const fn of docListeners.get('keydown') ?? []) {
    fn({ key: 'Escape', preventDefault() {}, stopPropagation() {} })
  }
  await flush()
  assert.equal(findOne(view.tree(), n => 'data-phytory-mc-menu' in n.props), null)
  assert.ok(view.focusLog.some(el => el.props?.['data-phytory-mc-trigger'] === 'connected'))

  // Expanded footer mode (wide=true) opens upward (top-start) under command-dark
  activeTheme = 'command-dark'
  wideFlag = true
  view.rerender()
  await flush()
  const wideTrigger = findOne(view.tree(), n => n.props?.['data-phytory-mc-trigger'] === 'connected')
  wideTrigger.props.onClick()
  await flush()

  const wideMenu = findOne(view.tree(), n => 'data-phytory-mc-menu' in n.props)
  assert.ok(wideMenu)
  assert.equal(wideMenu.props['data-placement'], 'top-start')
  assert.equal(wideMenu.props['data-phytory-theme'], 'command-dark')
  assert.equal(parseInt(wideMenu.props.style.top, 10) < wideAnchorBox.top, true)

  // Outside pointerdown closes
  for (const fn of docListeners.get('pointerdown') ?? []) fn({ target: { tag: 'main' } })
  await flush()
  assert.equal(findOne(view.tree(), n => 'data-phytory-mc-menu' in n.props), null)

  // CSS contract: .dsh-td-floating-popover defines 3-theme tokens and .dsh-td-mc-menu is not clipped by position: absolute
  assert.match(clientCssText, /\.dsh-td-floating-popover\s*\{[\s\S]*?position:\s*fixed/)
  assert.match(clientCssText, /\[data-phytory-theme="precision-dark"\]\.dsh-td-floating-popover/)
  assert.match(clientCssText, /\[data-phytory-theme="command-dark"\]\.dsh-td-floating-popover/)
  assert.equal(/\.dsh-td-mc-menu\s*\{[^}]*position:\s*absolute/i.test(clientCssText), false)

  view.unmount()
})

test('DeepSeek account.watch unwraps dsh 0.3.0 AccountUpdate.state and preserves 0.2.1 bare AccountView, routing initializeDefaultModel via remote.models first (#292)', async (t) => {
  const flush = async (ticks = 6) => {
    for (let i = 0; i < ticks; i += 1) await new Promise((resolve) => setTimeout(resolve, 0))
  }

  // Helper to build a controllable async-iterable frame stream
  const makeStream = (frames) => {
    let accepted = 0
    let disposed = false
    return {
      get accepted() { return accepted },
      get disposed() { return disposed },
      dispose() { disposed = true },
      async *[Symbol.asyncIterator]() {
        for (const value of frames) {
          yield {
            value,
            accept() { accepted += 1 },
          }
        }
      },
    }
  }

  // 1) dsh 0.3.0: AccountUpdate { type, state } frames + remote.models.initializeDefaultModel()
  const initCalls30 = []
  const stream30 = makeStream([
    {
      type: 'snapshot',
      state: { status: 'signed-out', links: {}, attempt: null },
    },
    {
      type: 'credentials-changed',
      state: {
        status: 'credential-stored',
        links: {},
        attempt: { id: 'att-030', phase: 'succeeded' },
      },
    },
  ])
  const ctrl30 = createModelConnectionController({
    getRemoteAccount: () => ({
      watch: () => stream30,
      getProfile: async () => ({ ok: true, value: { status: 'ready', value: { name: 'Alice 0.3.0' } } }),
    }),
    getRemoteModels: () => ({
      initializeDefaultModel: async () => {
        initCalls30.push('remote.models')
        return { ok: true }
      },
    }),
    getRemoteSession: () => ({
      initializeDefaultModel: async () => {
        initCalls30.push('remote.session')
        return { ok: true }
      },
    }),
    openRemoteStream: () => stream30,
    getModelCatalog: async () => ({ models: [{ id: 'deepseek::deepseek-chat' }] }),
  })
  t.after(() => ctrl30.dispose())
  ctrl30.startAccountStream()
  await flush(10)

  assert.equal(stream30.accepted, 2)
  assert.equal(ctrl30.getSnapshot().deepseek.signedIn, true)
  assert.equal(ctrl30.getSnapshot().deepseek.view?.status, 'credential-stored')
  assert.equal(ctrl30.getSnapshot().deepseek.profileLabel, 'Alice 0.3.0')
  assert.deepEqual(initCalls30, ['remote.models'])

  // 2) dsh 0.2.1 legacy: bare AccountView frames + remote.session.initializeDefaultModel() fallback
  const initCalls21 = []
  const stream21 = makeStream([
    { status: 'signed-out', links: {}, attempt: null },
    { status: 'credential-stored', links: {}, attempt: { id: 'att-021', phase: 'succeeded' } },
  ])
  const ctrl21 = createModelConnectionController({
    getRemoteAccount: () => ({
      watch: () => stream21,
      getProfile: async () => ({ ok: true, value: { status: 'ready', value: { name: 'Bob 0.2.1' } } }),
    }),
    getRemoteModels: () => null,
    getRemoteSession: () => ({
      initializeDefaultModel: async () => {
        initCalls21.push('remote.session')
        return { ok: true }
      },
    }),
    openRemoteStream: () => stream21,
    getModelCatalog: async () => ({ models: [] }),
  })
  t.after(() => ctrl21.dispose())
  ctrl21.startAccountStream()
  await flush(10)

  assert.equal(stream21.accepted, 2)
  assert.equal(ctrl21.getSnapshot().deepseek.signedIn, true)
  assert.equal(ctrl21.getSnapshot().deepseek.view?.status, 'credential-stored')
  assert.equal(ctrl21.getSnapshot().deepseek.profileLabel, 'Bob 0.2.1')
  assert.deepEqual(initCalls21, ['remote.session'])
})
