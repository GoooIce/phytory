import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import { Script, constants as vmConstants } from 'node:vm'

const workbenchProviders = new Map()
let activeWorkbenchRunId = null
globalThis.__phytoryTestWorkbenchProviders = workbenchProviders
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '/thoughtdag/workbench.mjs' && activeWorkbenchRunId !== null) {
      return { shortCircuit: true, url: `phytory-test://workbench/${activeWorkbenchRunId}` }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url.startsWith('phytory-test://workbench/')) {
      const id = url.slice('phytory-test://workbench/'.length)
      return {
        shortCircuit: true,
        format: 'module',
        source: `const mod = await globalThis.__phytoryTestWorkbenchProviders.get(${JSON.stringify(id)})(); export const BRAND = mod.BRAND; export const sidebarBridge = mod.sidebarBridge; export const mountWorkbench = mod.mountWorkbench;`,
      }
    }
    return nextLoad(url, context)
  },
})

const source = await readFile(new URL('./client.js', import.meta.url), 'utf8')

/** Load the actual adapter with native session services; no DOM render, bundle,
 * provider, server or network is started by this test. */
function adapter(t, initialPreset = 'standard') {
  const calls = [], cleanups = []
  let entries = [], eventListener
  const eventSource = { getSnapshot: () => ({ entries }), subscribe(listener) { eventListener = listener; return () => { eventListener = undefined } } }
  let preset = initialPreset, admissionOk = true
  const sessionId = 'session-1', requestId = 'native-request-1'
  const session = {
    projections: { faceOf: () => ({ getSnapshot: () => preset }) },
    getSnapshot: () => ({ openState: 'ready', running: false, removed: false }),
    subscribe: () => () => {},
    beginSubmission(value) {
      calls.push({ kind: 'begin', value: structuredClone(value) })
      return { requestId, abandon() { calls.push({ kind: 'abandon' }) } }
    },
    async prompt(parts, mode, attachments, id) {
      calls.push({ kind: 'prompt', parts: structuredClone(parts), mode, attachments, id })
      return { ok: true }
    },
  }
  const ctx = {
    sessions: {
      list: { getSnapshot: () => ({ byId: { [sessionId]: { id: sessionId } } }) },
      create(value) { calls.push({ kind: 'create', value: structuredClone(value) }); return sessionId },
      retain() { return { ready: Promise.resolve({ session, eventSource }), release() { calls.push({ kind: 'release' }) } } },
    },
    uiSession: { sessionStatus: { getSnapshot: () => new Map(), subscribe: () => () => {} } },
    slots: { inject() {}, register: () => () => {} }, layout: {},
    locale: { register: () => () => {}, bind: () => key => key },
    effect(fn) { cleanups.push(fn()) },
  }
  let plugin
  const window = { __ModuleLoader__: { load(spec) { plugin = spec.factory(name => {
    assert.equal(name, 'react'); return { createElement() {} }
  }) } }, setTimeout() {} }
  const script = new Script(source, {
    filename: 'workbench/dsh/client.js',
    importModuleDynamically: () => new Promise(() => {}),
  })
  script.runInNewContext({ window, console: { warn() {}, info() {}, error() {} },
    performance: { now: () => 0 }, localStorage: { getItem: () => null },
    location: { search: '?tdPanel=off' }, URLSearchParams, URL,
    document: { head: { querySelector: () => ({ textContent: '' }), querySelectorAll: () => [] } },
    async fetch(url, options) {
      calls.push({ kind: 'admit', url, body: JSON.parse(options.body) })
      return { ok: admissionOk, status: admissionOk ? 200 : 409 }
    },
  })
  plugin.apply(ctx)
  t.after(() => { for (const cleanup of cleanups.reverse()) cleanup?.() })
  return { api: window.__dshThoughtDagHost.canvasExecution, calls, sessionId, requestId,
    setPreset(value) { preset = value }, rejectAdmission() { admissionOk = false },
    events(value) { entries = value; eventListener?.() } }
}

test('native observer exposes only real text deltas from its session and stops after release', async t => {
  const f = adapter(t), snapshots = []
  const observer = await f.api.observe(f.sessionId, value => snapshots.push(value))
  const chunk = (turn, attemptId, value) => ({ type: 'transient', event: { type: 'assistant/live-chunk',
    data: { turn, step: 1, attemptId, chunk: value } } })
  f.events([chunk(7, 'a', { type: 'block-start', index: 0, blockType: 'text' }),
    chunk(7, 'a', { type: 'text-delta', index: 0, text: '首段' }),
    chunk(7, 'a', { type: 'reasoning-delta', index: 1, text: '不可展示' })])
  assert.deepEqual(JSON.parse(JSON.stringify(snapshots.at(-1).liveAnswers)), [
    { sessionId: f.sessionId, turn: 7, step: 1, attemptId: 'a', text: '首段' },
  ])
  f.events([chunk(7, 'a', { type: 'block-start', index: 0, blockType: 'text' }),
    chunk(7, 'a', { type: 'text-delta', index: 0, text: '首段' }),
    chunk(7, 'a', { type: 'text-delta', index: 0, text: '第二段' }),
    chunk(7, 'a', { type: 'block-end', index: 0, block: { type: 'text', text: '首段第二段' } })])
  assert.equal(snapshots.at(-1).liveAnswers[0].text, '首段第二段')
  f.events([chunk(7, 'a', { type: 'text-delta', index: 0, text: '已提交的片段' }),
    { type: 'event', event: { type: 'assistant/message', data: { turn: 7, step: 1 } } }])
  assert.deepEqual(JSON.parse(JSON.stringify(snapshots.at(-1).liveAnswers)), [])
  observer.release()
  const count = snapshots.length
  f.events([chunk(7, 'a', { type: 'text-delta', index: 0, text: '不可投递' })])
  assert.equal(snapshots.length, count)
})

test('native session creation defaults to standard without domain extensions and ignores retired protocols', async t => {
  const f = adapter(t)
  for (const [options, expected] of [
    [{ protocol: 'research-consultation.v1', researchTask: true }, 'standard'],
    [{ protocol: 'research-opportunity.v1' }, 'standard'],
    [{ protocol: 'investigation.v1' }, 'standard'],
    [{ protocol: 'investigation.v1', compareExplanations: true }, 'standard'],
    [{ researchTask: true }, 'standard'],
    [undefined, 'standard'],
  ]) {
    await f.api.create(options)
    assert.equal(f.calls.at(-1).value.agentPreset, expected)
  }
})

test('listPresets falls back to standard only and getRegisteredPresets resolves domain extension protocolPresets', async t => {
  const cleanups = []
  const calls = []
  const ctx = {
    sessions: { list: { getSnapshot: () => ({ byId: {} }) }, create: value => { calls.push(value); return 's1' }, retain: () => ({ ready: Promise.resolve({}), release() {} }) },
    uiSession: { sessionStatus: { getSnapshot: () => new Map(), subscribe: () => () => {} } },
    slots: { inject() {}, register: () => () => {} },
    layout: {},
    locale: { register: () => () => {}, bind: () => key => key },
    effect(fn) { cleanups.push(fn()) },
  }
  let plugin
  const window = { __ModuleLoader__: { load(spec) { plugin = spec.factory(() => ({ createElement() {} })) } }, setTimeout() {} }
  new Script(source, { filename: 'workbench/dsh/client.js', importModuleDynamically: () => new Promise(() => {}) }).runInNewContext({
    window,
    AbortSignal,
    console: { warn() {}, info() {}, error() {} },
    performance: { now: () => 0 },
    localStorage: { getItem: () => null },
    location: { search: '?tdPanel=off' },
    URLSearchParams,
    URL,
    document: { head: { querySelector: () => ({ textContent: '' }), querySelectorAll: () => [] } },
    async fetch(url) {
      if (url === '/thoughtdag/api/workbench/extensions') {
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              extensions: [
                {
                  id: 'example-domain',
                  name: 'Example Domain',
                  protocolPresets: {
                    'investigation.v1': 'domain-investigation',
                    'investigation.v1:compare': 'domain-comparison',
                    researchTask: 'domain-research',
                    default: 'domain-default',
                  },
                },
              ],
            }
          },
        }
      }
      return { ok: false, status: 404, async json() { return {} } }
    },
  })
  plugin.apply(ctx)
  t.after(() => { for (const cleanup of cleanups.reverse()) cleanup?.() })

  const api = window.__dshThoughtDagHost.canvasExecution
  const fallback = JSON.parse(JSON.stringify(await api.listPresets()))
  assert.deepEqual(fallback.map(p => p.id), ['standard'])
  assert.equal(fallback[0].name, '标准模式')

  const registered = await api.getRegisteredPresets()
  assert.equal(registered.protocolPresets['investigation.v1'], 'domain-investigation')
  await api.create({ protocol: 'investigation.v1' })
  assert.equal(calls.at(-1).agentPreset, 'domain-investigation')
  await api.create({ protocol: 'investigation.v1', compareExplanations: true })
  assert.equal(calls.at(-1).agentPreset, 'domain-comparison')
  await api.create({ researchTask: true })
  assert.equal(calls.at(-1).agentPreset, 'domain-research')
  await api.create(undefined)
  assert.equal(calls.at(-1).agentPreset, 'domain-default')
})

test('wrong native preset prevents admission and submission', async t => {
  const f = adapter(t, 'other-preset')
  const observer = await f.api.observe(f.sessionId, () => {})
  await assert.rejects(observer.submit('prompt', async () => {}, { protocol: 'investigation.v1', taskId: 'task-1', maxCalls: 3, deadlineMs: 10000, datasetVersion: 'ds1' }), /preset/)
  assert.deepEqual(f.calls, [])
  observer.release()
})

test('failed admission abandons the native submission and never sends the prompt', async t => {
  const f = adapter(t, 'standard')
  f.rejectAdmission()
  const observer = await f.api.observe(f.sessionId, () => {})
  await assert.rejects(observer.submit('prompt', async () => {}, { protocol: 'investigation.v1', taskId: 'task-1', maxCalls: 3, deadlineMs: 10000, datasetVersion: 'ds1' }), /409/)
  assert.deepEqual(f.calls.map(call => call.kind), ['begin', 'admit', 'abandon'])
  observer.release()
})

test('investigation admissions retain their protocol-specific fields', async t => {
  const f = adapter(t, 'standard')
  const observer = await f.api.observe(f.sessionId, () => {})
  const task = { protocol: 'investigation.v1', taskId: 'task-1', maxCalls: 3, deadlineMs: 10000, datasetVersion: 'ds1' }
  const result = await observer.submit('original prompt', async id => { f.calls.push({ kind: 'before', id }) }, task)
  assert.equal(result.accepted, true)
  assert.deepEqual(f.calls.map(call => call.kind), ['begin', 'before', 'admit', 'prompt'])
  assert.deepEqual(f.calls.find(call => call.kind === 'admit').body,
    { ...task, promptText: 'original prompt', sessionId: f.sessionId, requestId: f.requestId })
  observer.release()
})

test('canvasExecution.listSkills prefers /thoughtdag/api/skills with workspaceId/sessionId and falls back to remote.skills preserving source/path/modelInvocable', async t => {
  const fetchCalls = []
  let fetchMode = 'ok'
  const cleanups = []
  const remoteSkills = {
    async list({ sessionId }) {
      return {
        ok: true,
        value: {
          skills: [
            {
              name: 'paper-plot',
              description: '期刊排版图',
              path: `/repo/.dsh/skills/paper-plot/SKILL.md`,
              modelInvocable: false,
            },
            {
              name: 'external-global',
              description: `session:${sessionId}`,
              path: '/Users/dev/.agents/skills/external-global/SKILL.md',
              modelInvocable: true,
            },
          ],
        },
      }
    },
  }
  const ctx = {
    sessions: { list: { getSnapshot: () => ({ byId: {} }) }, retain: () => ({ ready: Promise.resolve({}), release() {} }) },
    uiSession: { sessionStatus: { getSnapshot: () => new Map(), subscribe: () => () => {} } },
    slots: { inject() {}, register: () => () => {} },
    layout: {},
    locale: { register: () => () => {}, bind: () => key => key },
    effect(fn) { cleanups.push(fn()) },
    remote: { skills: remoteSkills },
    inject(deps, cb) {
      if (deps.includes('remote.skills')) return cb({ remote: { skills: remoteSkills } })
      return undefined
    },
  }
  let plugin
  const window = { __ModuleLoader__: { load(spec) { plugin = spec.factory(() => ({ createElement() {} })) } }, setTimeout() {} }
  new Script(source, { filename: 'workbench/dsh/client.js', importModuleDynamically: () => new Promise(() => {}) }).runInNewContext({
    window,
    AbortSignal,
    console: { warn() {}, info() {}, error() {} },
    performance: { now: () => 0 },
    localStorage: { getItem: () => null },
    location: { search: '?tdPanel=off' },
    URLSearchParams,
    URL,
    document: { head: { querySelector: () => ({ textContent: '' }), querySelectorAll: () => [] } },
    async fetch(url, options) {
      fetchCalls.push({ url, options })
      if (fetchMode === 'ok') {
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              skills: [
                {
                  name: 'ask-phytory',
                  description: '禾络技能入口路由',
                  source: 'project-dsh',
                  path: '/ws/one/.dsh/skills/ask-phytory/SKILL.md',
                  modelInvocable: false,
                },
              ],
            }
          },
        }
      }
      return { ok: false, status: 503, async json() { return { error: 'unavailable' } } }
    },
  })
  plugin.apply(ctx)
  t.after(() => { for (const cleanup of cleanups.reverse()) cleanup?.() })

  const host = window.__dshThoughtDagHost

  // 1. Blank root node with workspaceId only -> calls /thoughtdag/api/skills
  const fromRoute = JSON.parse(JSON.stringify(await host.canvasExecution.listSkills({ workspaceId: 'ws-1' })))
  assert.equal(fetchCalls[0].url, '/thoughtdag/api/skills?workspaceId=ws-1')
  assert.deepEqual(fromRoute, [
    {
      name: 'ask-phytory',
      description: '禾络技能入口路由',
      source: 'project-dsh',
      path: '/ws/one/.dsh/skills/ask-phytory/SKILL.md',
      modelInvocable: false,
    },
  ])

  // 2. Legacy string sessionId -> passes sessionId query param
  await host.canvasExecution.listSkills('sess-legacy')
  assert.equal(fetchCalls[1].url, '/thoughtdag/api/skills?sessionId=sess-legacy')

  // 3. Fallback to remote.skills when host route fails -> preserves path/modelInvocable and infers project-dsh
  fetchMode = 'fail'
  const fallback = JSON.parse(JSON.stringify(await host.canvasExecution.listSkills({ sessionId: 'sess-fb' })))
  assert.deepEqual(fallback, [
    {
      name: 'paper-plot',
      description: '期刊排版图',
      source: 'project-dsh',
      path: '/repo/.dsh/skills/paper-plot/SKILL.md',
      modelInvocable: false,
    },
    {
      name: 'external-global',
      description: 'session:sess-fb',
      source: 'user-agents',
      path: '/Users/dev/.agents/skills/external-global/SKILL.md',
      modelInvocable: true,
    },
  ])
})

test('canvasExecution.create passes through custom cwd and bridges subagents and streamEvents without materials HTTP methods', async t => {
  const fetchCalls = []
  const sessionCreates = []
  const cleanups = []
  const ctx = {
    sessions: {
      list: { getSnapshot: () => ({ byId: {} }) },
      create(opts) { sessionCreates.push(structuredClone(opts)); return 'sess-cwd-1' },
      retain: () => ({ ready: Promise.resolve({}), release() {} }),
    },
    uiSession: { sessionStatus: { getSnapshot: () => new Map(), subscribe: () => () => {} } },
    slots: { inject() {}, register: () => () => {} },
    layout: {},
    locale: { register: () => () => {}, bind: () => key => key },
    effect(fn) { cleanups.push(fn()) },
  }
  let plugin
  const window = { __ModuleLoader__: { load(spec) { plugin = spec.factory(() => ({ createElement() {} })) } }, setTimeout() {} }
  new Script(source, { filename: 'workbench/dsh/client.js', importModuleDynamically: () => new Promise(() => {}) }).runInNewContext({
    window,
    AbortSignal,
    console: { warn() {}, info() {}, error() {} },
    performance: { now: () => 0 },
    localStorage: { getItem: () => null },
    location: { search: '?tdPanel=off' },
    URLSearchParams,
    URL,
    document: { head: { querySelector: () => ({ textContent: '' }), querySelectorAll: () => [] } },
    async fetch(url, options) {
      fetchCalls.push({ url, method: options?.method, body: options?.body ? JSON.parse(options.body) : undefined })
      if (url.startsWith('/thoughtdag/api/session-events/')) {
        return { ok: true, status: 200, async json() { return { sessionId: 'sess-cwd-1', events: [{ seq: 3, type: 'step/start' }], nextSeq: 3, totalTokens: 42000, smartZone: 'normal' } } }
      }
      if (url === '/thoughtdag/api/subagents/dispatch') {
        return { ok: true, status: 202, async json() { return { job: { id: 'sub-1', status: 'queued' }, stats: { maxActive: 8 } } } }
      }
      return { ok: true, status: 200, async json() { return { extensions: [] } } }
    },
  })
  plugin.apply(ctx)
  t.after(() => { for (const cleanup of cleanups.reverse()) cleanup?.() })

  const host = window.__dshThoughtDagHost
  await host.canvasExecution.create({ workspaceId: 'ws-1', cwd: '/tmp/worktree-slice-1', agentPreset: 'standard' })
  assert.equal(sessionCreates[0].cwd, '/tmp/worktree-slice-1')
  assert.equal(sessionCreates[0].workspaceId, 'ws-1')

  const streamed = await host.canvasExecution.streamEvents('sess-cwd-1', { since: 2 })
  assert.equal(streamed.ok, true)
  assert.equal(streamed.nextSeq, 3)

  const dispatched = await host.canvasExecution.subagents.dispatch({ lane: 'foreground', prompt: 'run slice', cwd: '/tmp/worktree-slice-1' })
  assert.equal(dispatched.job.id, 'sub-1')

  assert.equal(host.researchMaterials.readWorkspaceText, undefined)
  assert.equal(host.researchMaterials.openWorkspacePath, undefined)
})

test('observer supports unlimited multi-turn ask_user_question answers and cancelQuestion on one session', async t => {
  const cleanups = []
  const answered = []
  let cancelledCount = 0
  let currentInteraction = null
  const statusListeners = new Set()
  const sessionId = 'sess-multi-qa'
  const makeQuestionInteraction = (callId, questionText) => ({
    key: `question:${sessionId}:${callId}`,
    kind: 'question',
    sessionId,
    callId,
    questions: [{ id: `q-${callId}`, question: questionText, options: [{ label: 'A' }, { label: 'B' }] }],
    subscribe: () => () => {},
    getSnapshot: () => ({ closed: false, state: 'open', channel: 'waterfall' }),
    async answer(payload) { answered.push({ callId, payload }) },
    async cancel() { cancelledCount += 1 },
  })
  const ctx = {
    sessions: {
      list: { getSnapshot: () => ({ byId: { [sessionId]: { id: sessionId } } }) },
      retain: () => ({
        ready: Promise.resolve({
          session: { getSnapshot: () => ({ openState: 'ready', running: true, removed: false }), subscribe: () => () => {} },
          eventSource: { getSnapshot: () => ({ entries: [] }), subscribe: () => () => {} },
        }),
        release() {},
      }),
    },
    uiSession: {
      sessionStatus: {
        getSnapshot: () => new Map([[sessionId, { pendingInteraction: currentInteraction }]]),
        subscribe: fn => { statusListeners.add(fn); return () => statusListeners.delete(fn) },
      },
    },
    slots: { inject() {}, register: () => () => {} },
    layout: {},
    locale: { register: () => () => {}, bind: () => key => key },
    effect(fn) { cleanups.push(fn()) },
  }
  let plugin
  const window = { __ModuleLoader__: { load(spec) { plugin = spec.factory(() => ({ createElement() {} })) } }, setTimeout() {} }
  new Script(source, { filename: 'workbench/dsh/client.js', importModuleDynamically: () => new Promise(() => {}) }).runInNewContext({
    window, AbortSignal, console: { warn() {}, info() {}, error() {} }, performance: { now: () => 0 },
    localStorage: { getItem: () => null }, location: { search: '?tdPanel=off' }, URLSearchParams, URL,
    document: { head: { querySelector: () => ({ textContent: '' }), querySelectorAll: () => [] } },
    async fetch() { return { ok: true, status: 200, async json() { return { extensions: [] } } } },
  })
  plugin.apply(ctx)
  t.after(() => { for (const cleanup of cleanups.reverse()) cleanup?.() })

  const snapshots = []
  currentInteraction = makeQuestionInteraction('call-1', '第 1 轮问题？')
  const observer = await window.__dshThoughtDagHost.canvasExecution.observe(sessionId, s => snapshots.push(s))
  assert.equal(snapshots.at(-1).interaction.answerable, true)
  await observer.answerQuestion(`question:${sessionId}:call-1`, 'call-1', [{ id: 'q-call-1', selected: ['A'] }])

  // Round 2 on the SAME continuous session must also be answerable
  currentInteraction = makeQuestionInteraction('call-2', '第 2 轮问题？')
  for (const fn of statusListeners) fn()
  assert.equal(snapshots.at(-1).interaction.answerable, true)
  await observer.answerQuestion(`question:${sessionId}:call-2`, 'call-2', [{ id: 'q-call-2', selected: ['B'] }])

  // Round 3 can be cancelled cleanly
  currentInteraction = makeQuestionInteraction('call-3', '第 3 轮问题？')
  for (const fn of statusListeners) fn()
  assert.equal(snapshots.at(-1).interaction.answerable, true)
  await observer.cancelQuestion(`question:${sessionId}:call-3`, 'call-3')

  assert.equal(answered.length, 2)
  assert.equal(cancelledCount, 1)
  observer.release()
})

test('settings.onboarding shadows upstream welcome-notice and rebrands hero mark, title, and upstream locale strings', t => {
  const cleanups = []
  const registeredSlots = []
  const registeredLocales = {}
  const upstreamDicts = new Map([
    ['pluginManager', new Map([
      ['zh', { installGuideSafety: '来源不明的插件可能损坏 DeepSeek Harness。' }],
      ['en', { installGuideSafety: 'Untrusted plugins can damage DeepSeek Harness.' }],
    ])],
  ])
  let publishCount = 0
  const ctx = {
    sessions: { list: { getSnapshot: () => ({ byId: {} }) } },
    uiSession: { sessionStatus: { getSnapshot: () => new Map(), subscribe: () => () => {} } },
    slots: {
      inject(name, factory) {
        if (name === 'settings.onboarding' || name === 'conversation.hero.brand.mark') cleanups.push(factory())
      },
      register(options, component) {
        registeredSlots.push({ options, component })
        return () => {}
      },
    },
    layout: {},
    locale: {
      dicts: upstreamDicts,
      snapshot: { active: 'zh' },
      publish() { publishCount += 1 },
      register(ns, dicts) {
        registeredLocales[ns] = dicts
        return () => {}
      },
      bind: () => key => key,
    },
    effect(fn) { cleanups.push(fn()) },
  }
  let plugin
  const doc = {
    title: 'DeepSeek Harness',
    head: { querySelector: () => ({ textContent: '' }), querySelectorAll: () => [] },
  }
  const window = { __ModuleLoader__: { load(spec) { plugin = spec.factory(() => ({ createElement() {} })) } }, setTimeout() {} }
  new Script(source, { filename: 'workbench/dsh/client.js', importModuleDynamically: () => new Promise(() => {}) }).runInNewContext({
    window, console: { warn() {}, info() {}, error() {} }, performance: { now: () => 0 },
    localStorage: { getItem: () => null }, location: { search: '?tdPanel=off' }, URLSearchParams, URL,
    document: doc,
    async fetch() { return { ok: true, status: 200, async json() { return { extensions: [] } } } },
  })
  plugin.apply(ctx)
  t.after(() => { for (const cleanup of cleanups.reverse()) cleanup?.() })

  assert.equal(doc.title, 'Phytory 禾络')

  const heroSlot = registeredSlots.find(entry => entry.options?.name === 'conversation.hero.brand.mark')
  assert.ok(heroSlot, 'must shadow conversation.hero.brand.mark with Phytory BrandMark')
  assert.equal(heroSlot.options.priority, -100)

  const welcomeSlot = registeredSlots.find(entry => entry.options?.name === 'settings.onboarding' && entry.options?.id === 'welcome-notice')
  assert.ok(welcomeSlot, 'must register settings.onboarding welcome-notice shadow entry')
  assert.equal(welcomeSlot.options.order, -100)
  assert.equal(welcomeSlot.options.priority, -100)
  assert.equal(typeof welcomeSlot.component, 'function')

  const dicts = registeredLocales['dsh-thoughtdag-workbench']
  assert.ok(dicts?.zh?.welcomeTitle?.includes('禾络'))
  assert.ok(dicts?.zh?.welcomeBody?.includes('禾络（Phytory）'))
  assert.equal(/DeepSeek Harness/i.test(dicts?.zh?.welcomeBody ?? ''), false)
  assert.ok(dicts?.en?.welcomeTitle?.includes('Phytory'))
  assert.equal(/DeepSeek Harness/i.test(dicts?.en?.welcomeBody ?? ''), false)

  assert.equal(upstreamDicts.get('pluginManager').get('zh').installGuideSafety, '来源不明的插件可能损坏 禾络（Phytory）。')
  assert.equal(upstreamDicts.get('pluginManager').get('en').installGuideSafety, 'Untrusted plugins can damage Phytory.')
  assert.ok(publishCount >= 1)
})

test('researchMaterials exposes workspace state, pickDirectory, createWorkspace, and openWorkspace for onboarding', async t => {
  const cleanups = []
  const opened = []
  const createdCalls = []
  const listeners = new Set()
  let items = []
  const ctx = {
    sessions: { list: { getSnapshot: () => ({ byId: {} }) } },
    uiSession: { sessionStatus: { getSnapshot: () => new Map(), subscribe: () => () => {} } },
    workspaces: {
      list: {
        getSnapshot: () => ({ phase: 'ready', state: 'ready', items }),
        subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn) },
      },
      async create(payload) {
        createdCalls.push(payload)
        const ws = { workspaceId: 'ws-created', path: payload.path, title: 'default', sessionIds: [] }
        items = [ws]
        for (const fn of listeners) fn()
        return ws
      },
    },
    uiWorkspace: {
      pickDirectory: async () => '/tmp/phytory-picked',
      openWorkspace: async (id) => { opened.push(id) },
    },
    slots: { inject() {}, register: () => () => {} },
    layout: {},
    locale: { register: () => () => {}, bind: () => key => key },
    effect(fn) { cleanups.push(fn()) },
  }
  let plugin
  const window = { __ModuleLoader__: { load(spec) { plugin = spec.factory(() => ({ createElement() {} })) } }, setTimeout() {} }
  new Script(source, { filename: 'workbench/dsh/client.js', importModuleDynamically: () => new Promise(() => {}) }).runInNewContext({
    window, console: { warn() {}, info() {}, error() {} }, performance: { now: () => 0 },
    localStorage: { getItem: () => null }, location: { search: '?tdPanel=off' }, URLSearchParams, URL,
    document: { title: 'Phytory 禾络', head: { querySelector: () => ({ textContent: '' }), querySelectorAll: () => [] } },
    async fetch() { return { ok: true, status: 200, async json() { return { extensions: [] } } } },
  })
  plugin.apply(ctx)
  t.after(() => { for (const cleanup of cleanups.reverse()) cleanup?.() })

  const rm = window.__dshThoughtDagHost.researchMaterials
  assert.deepEqual(JSON.parse(JSON.stringify(rm.getWorkspacesState())), { phase: 'ready', items: [] })
  assert.equal(await rm.pickDirectory(), '/tmp/phytory-picked')
  let notified = 0
  const unsub = rm.subscribeWorkspaces(() => { notified += 1 })
  const created = await rm.createWorkspace({ path: '/tmp/phytory-default', title: 'default' })
  unsub()
  assert.equal(created.workspaceId, 'ws-created')
  assert.deepEqual(JSON.parse(JSON.stringify(createdCalls)), [{ path: '/tmp/phytory-default' }])
  assert.deepEqual(opened, ['ws-created'])
  assert.equal(notified, 1)
})

// ---------------------------------------------------------------------------
// Reusable hooks-capable virtual-tree React harness for sidebar verification
// seam (shared across tickets #73, #74, #75).
// ---------------------------------------------------------------------------

function createTestReact() {
  const Fragment = Symbol('Fragment')
  const createElement = (type, props, ...children) => ({
    $$el: true,
    type,
    props: props ?? {},
    children,
  })

  let activeInstance = null
  let activeHookIndex = 0
  let scheduleRerender = null

  const useState = (initial) => {
    const inst = activeInstance
    const idx = activeHookIndex++
    if (!(idx in inst.hooks)) {
      inst.hooks[idx] = { value: typeof initial === 'function' ? initial() : initial }
    }
    const slot = inst.hooks[idx]
    const setState = (next) => {
      const nextValue = typeof next === 'function' ? next(slot.value) : next
      if (!Object.is(slot.value, nextValue)) {
        slot.value = nextValue
        scheduleRerender?.()
      }
    }
    return [slot.value, setState]
  }

  const useRef = (initial) => {
    const inst = activeInstance
    const idx = activeHookIndex++
    if (!(idx in inst.hooks)) {
      inst.hooks[idx] = { current: initial }
    }
    return inst.hooks[idx]
  }

  const useEffect = (fn, deps) => {
    const inst = activeInstance
    const idx = activeHookIndex++
    inst.pendingEffects.push({ idx, fn, deps })
  }

  const useCallback = (fn) => fn
  const React = { createElement, Fragment, useState, useRef, useEffect, useCallback }

  const mount = (renderRoot) => {
    const instances = new Map()
    const focusLog = []
    let currentTree = null
    let dirty = false
    let rendering = false
    let microtaskQueued = false

    const depsChanged = (prev, next) => {
      if (next === undefined || prev === undefined) return true
      if (prev.length !== next.length) return true
      for (let i = 0; i < next.length; i += 1) {
        if (!Object.is(prev[i], next[i])) return true
      }
      return false
    }

    const renderNode = (node, path, visited, parent) => {
      if (node === null || node === undefined || typeof node === 'boolean') return []
      if (typeof node === 'string' || typeof node === 'number') return [String(node)]
      if (Array.isArray(node)) {
        const out = []
        for (let i = 0; i < node.length; i += 1) {
          const item = node[i]
          const seg = item && typeof item === 'object' && item.props?.key != null ? `k:${item.props.key}` : String(i)
          out.push(...renderNode(item, `${path}/${seg}`, visited, parent))
        }
        return out
      }
      if (!node.$$el) return [String(node)]
      if (node.type === Fragment) {
        return renderNode(node.children, `${path}/frag`, visited, parent)
      }
      if (typeof node.type === 'function') {
        const compPath = `${path}/${node.type.name || 'Comp'}`
        visited.add(compPath)
        let inst = instances.get(compPath)
        if (!inst || inst.fn !== node.type) {
          if (inst) {
            for (const eff of Object.values(inst.effects)) eff.cleanup?.()
          }
          inst = { fn: node.type, hooks: [], effects: {}, pendingEffects: [] }
          instances.set(compPath, inst)
        }
        inst.pendingEffects = []
        const prevInst = activeInstance
        const prevIdx = activeHookIndex
        activeInstance = inst
        activeHookIndex = 0
        let output
        try {
          output = node.type({ ...node.props, children: node.children })
        } finally {
          activeInstance = prevInst
          activeHookIndex = prevIdx
        }
        return renderNode(output, `${compPath}/0`, visited, parent)
      }
      const hostNode = {
        $$host: true,
        tag: node.type,
        props: { ...node.props },
        children: [],
        parent,
        focusCount: 0,
        focus() {
          this.focusCount += 1
          focusLog.push(this)
        },
      }
      if (node.props.ref && typeof node.props.ref === 'object') {
        node.props.ref.current = hostNode
      } else if (typeof node.props.ref === 'function') {
        node.props.ref(hostNode)
      }
      hostNode.children = renderNode(node.children, `${path}/${node.type}`, visited, hostNode)
      return [hostNode]
    }

    const commitRender = () => {
      if (rendering) { dirty = true; return }
      rendering = true
      try {
        for (let pass = 0; pass < 25; pass += 1) {
          dirty = false
          const visited = new Set()
          const nodes = renderNode(renderRoot(), 'root', visited, null)
          currentTree = nodes[0] ?? null
          for (const [key, inst] of [...instances.entries()]) {
            if (!visited.has(key)) {
              for (const eff of Object.values(inst.effects)) eff.cleanup?.()
              instances.delete(key)
            }
          }
          for (const key of visited) {
            const inst = instances.get(key)
            if (!inst) continue
            for (const pending of inst.pendingEffects) {
              const prev = inst.effects[pending.idx]
              if (!prev || depsChanged(prev.deps, pending.deps)) {
                prev?.cleanup?.()
                const cleanup = pending.fn()
                inst.effects[pending.idx] = {
                  deps: pending.deps,
                  cleanup: typeof cleanup === 'function' ? cleanup : null,
                }
              }
            }
          }
          if (!dirty) break
        }
      } finally {
        rendering = false
      }
    }

    scheduleRerender = () => {
      dirty = true
      if (!rendering && !microtaskQueued) {
        microtaskQueued = true
        queueMicrotask(() => {
          microtaskQueued = false
          if (dirty) commitRender()
        })
      }
    }

    commitRender()

    return {
      tree: () => currentTree,
      rerender: () => { commitRender(); return currentTree },
      async flush(turns = 6) {
        for (let i = 0; i < turns; i += 1) {
          await new Promise(resolve => setImmediate(resolve))
          if (dirty) commitRender()
        }
        return currentTree
      },
      focusLog,
      unmount() {
        for (const inst of instances.values()) {
          for (const eff of Object.values(inst.effects)) eff.cleanup?.()
        }
        instances.clear()
      },
    }
  }

  return { React, mount }
}

function findAll(root, predicate, out = []) {
  if (!root || typeof root !== 'object' || !root.$$host) return out
  if (predicate(root)) out.push(root)
  for (const child of root.children ?? []) {
    if (child && typeof child === 'object' && child.$$host) findAll(child, predicate, out)
  }
  return out
}

function findOne(root, predicate) {
  return findAll(root, predicate)[0] ?? null
}

function textOf(node) {
  if (node === null || node === undefined) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  return (node.children ?? []).map(textOf).join('')
}

function hasClass(node, className) {
  return String(node?.props?.className ?? '').split(/\s+/).filter(Boolean).includes(className)
}

function isHiddenInTree(node) {
  let cursor = node
  while (cursor) {
    if (cursor.props?.hidden === true) return true
    cursor = cursor.parent
  }
  return false
}

async function mountSidebar(t, options = {}) {
  const { React, mount } = createTestReact()
  const cleanups = []
  const calls = []
  let activePanel = options.activePanel ?? 'native-workbench'
  let collapsed = options.collapsed ?? false
  let currentLocale = options.locale ?? 'zh'
  let workspaceItems = options.workspaces ?? []
  let defaultWorkspaceId = options.defaultWorkspaceId ?? null
  let projectRows = options.projects ?? [{ id: 'proj-1', name: '拟南芥信号通路', archived: false }]
  let activeProjectId = options.activeProjectId ?? (projectRows[0]?.id ?? null)
  let createdCanvasSeq = 0
  let projectSource = options.source ?? 'project'
  let sessionSnapshot = options.sessions ?? { ids: [], byId: {} }
  const sessionAssociationsList = options.associations ?? []
  const pinnedSessionIds = options.pinnedSessionIds ?? []
  const archivedSessionIds = options.archivedSessionIds ?? []
  const workbenchMode = {
    route: options.initialMode?.route ?? 'canvas',
    sessionId: options.initialMode?.sessionId ?? null,
    workspaceId: options.initialMode?.workspaceId ?? null,
    workspaceFilter: options.initialMode?.workspaceFilter ?? '',
    stagePresentation: options.initialMode?.stagePresentation ?? false,
  }
  const modeListeners = new Set()
  const notifyMode = () => {
    for (const fn of modeListeners) fn()
  }

  const brand = options.brand ?? {
    name: 'Phytory',
    chineseName: '禾络',
    displayName: 'Phytory 禾络',
    assets: { mark: '/mark.png' },
  }

  const slotEntries = new Map()
  const slotListeners = new Map()
  const localeDicts = new Map()
  const localeListeners = new Set()
  const windowListeners = new Map()
  const documentListeners = new Map()
  const styles = new Map()
  const bridgeListeners = new Set()

  const addSlotEntry = (slotName, entry) => {
    const list = slotEntries.get(slotName) ?? []
    list.push(entry)
    slotEntries.set(slotName, list)
    for (const fn of slotListeners.get(slotName) ?? []) fn()
    return () => {
      const cur = slotEntries.get(slotName)
      if (!cur) return
      const idx = cur.indexOf(entry)
      if (idx >= 0) cur.splice(idx, 1)
      for (const fn of slotListeners.get(slotName) ?? []) fn()
    }
  }

  // Register extra host panels before plugin.apply so CanvasSidebar sees them
  for (const panel of options.extraPanels ?? [
    { id: 'host-chat', order: 10, label: '对话' },
    { id: 'host-settings', order: 40, label: '设置' },
  ]) {
    addSlotEntry('sidebar.panellist', {
      options: { name: 'sidebar.panellist', id: panel.id, order: panel.order, label: panel.label },
      component: () => React.createElement('span', { 'data-panel-icon': panel.id }),
    })
  }

  const sidebarBridge = {
    openCanvas() {
      calls.push({ kind: 'openCanvas' })
      workbenchMode.route = 'canvas'
      notifyMode()
    },
    openSessionMode(sessionId, opts) {
      calls.push({ kind: 'openSessionMode', sessionId: sessionId ?? null, options: { ...(opts ?? {}) } })
      workbenchMode.route = 'session'
      workbenchMode.sessionId = opts?.createNew ? null : (sessionId ?? workbenchMode.sessionId)
      if (opts && Object.prototype.hasOwnProperty.call(opts, 'workspaceId')) {
        workbenchMode.workspaceId = opts.workspaceId ?? null
      }
      notifyMode()
    },
    setWorkspaceFilter(wsId) {
      const normalized = typeof wsId === 'string' ? wsId.trim() : ''
      calls.push({ kind: 'setWorkspaceFilter', workspaceId: normalized })
      workbenchMode.workspaceFilter = normalized
      if (workbenchMode.route === 'session') {
        workbenchMode.workspaceId = normalized || null
      }
      notifyMode()
    },
    readWorkbenchMode() {
      return { ...workbenchMode }
    },
    subscribeWorkbenchMode(fn) {
      modeListeners.add(fn)
      return () => modeListeners.delete(fn)
    },
    async snapshot() {
      const activeRow = projectRows.find(p => p.id === activeProjectId) ?? projectRows[0] ?? null
      return {
        activeId: activeRow?.id ?? null,
        activeName: activeRow?.name ?? null,
        source: projectSource,
        readOnly: false,
        switchingProject: false,
        route: workbenchMode.route,
        activeSessionId: workbenchMode.sessionId,
        projects: projectRows,
      }
    },
    subscribe(fn) { bridgeListeners.add(fn); return () => bridgeListeners.delete(fn) },
    async sessionAssociations() { return sessionAssociationsList },
    subscribeSessionAssociations() { return () => {} },
    sessionLabel(session) { return session.title || session.id },
    async createProject(name) {
      const nextId = `proj-new-${++createdCanvasSeq}`
      const nextName = (typeof name === 'string' && name.trim()) ? name.trim() : '未命名画布'
      calls.push({ kind: 'createProject', id: nextId, name: nextName })
      projectRows = [{ id: nextId, name: nextName, archived: false }, ...projectRows]
      activeProjectId = nextId
      workbenchMode.route = 'canvas'
      for (const fn of bridgeListeners) fn()
      notifyMode()
      return nextId
    },
    async renameProject(id, name) {
      calls.push({ kind: 'renameProject', id, name })
      projectRows = projectRows.map(p => (p.id === id ? { ...p, name } : p))
      for (const fn of bridgeListeners) fn()
      return true
    },
    async switchProject(id) {
      calls.push({ kind: 'switchProject', id })
      activeProjectId = id
      workbenchMode.route = 'canvas'
      for (const fn of bridgeListeners) fn()
      notifyMode()
      return true
    },
  }

  let resolveDeferredWorkbench
  let rejectDeferredWorkbench
  const workbenchLoadMode = options.workbenchLoadMode ?? 'resolve'
  const workbenchError = options.workbenchError ?? new Error('workbench bundle failed to load')
  const runId = `wb-${++mountSidebar.seq}`
  const loadModule = () => {
    if (workbenchLoadMode === 'reject') return Promise.reject(workbenchError)
    if (workbenchLoadMode === 'deferred') {
      return new Promise((resolve, reject) => {
        resolveDeferredWorkbench = () => resolve({ BRAND: brand, sidebarBridge })
        rejectDeferredWorkbench = (err = workbenchError) => reject(err)
      })
    }
    return Promise.resolve({ BRAND: brand, sidebarBridge })
  }
  workbenchProviders.set(runId, loadModule)

  let mounted = null

  const ctx = {
    sessions: {
      list: { getSnapshot: () => sessionSnapshot },
      retain: () => ({ ready: Promise.resolve({}), release() {} }),
      ...(typeof options.createSession === 'function'
        ? {
            create: async (input) => {
              calls.push({ kind: 'createSession', input })
              return options.createSession(input)
            },
          }
        : {}),
      ...(typeof options.sessionSearch === 'function'
        ? { search: options.sessionSearch }
        : {}),
    },
    uiSession: { sessionStatus: { getSnapshot: () => new Map(), subscribe: () => () => {} } },
    workspaces: {
      list: { getSnapshot: () => ({ phase: 'ready', state: 'ready', items: workspaceItems }), subscribe: () => () => {} },
      rename: async (id, title) => { calls.push({ kind: 'renameWorkspace', id, title }) },
      delete: async (id) => { calls.push({ kind: 'deleteWorkspace', id }) },
    },
    uiWorkspace: {
      openWorkspace: async (id) => { calls.push({ kind: 'openWorkspace', id }) },
      openSession: (id) => { calls.push({ kind: 'openHostSession', id }) },
      pickDirectory: async () => '/tmp/picked',
      startSession: async () => { calls.push({ kind: 'startSession' }) },
    },
    slots: {
      inject(_name, factory) {
        const dispose = factory()
        if (typeof dispose === 'function') cleanups.push(dispose)
      },
      register(entryOptions, component) {
        return addSlotEntry(entryOptions.name, { options: entryOptions, component })
      },
      entriesOfSlot(name) {
        return [...(slotEntries.get(name) ?? [])]
      },
      subscribe(name, fn) {
        const set = slotListeners.get(name) ?? new Set()
        set.add(fn)
        slotListeners.set(name, set)
        return () => set.delete(fn)
      },
    },
    layout: {
      selectPanel(panelId) {
        calls.push({ kind: 'selectPanel', panelId })
        if (options.selectPanelThrows) throw new Error('panel mode unavailable')
        activePanel = panelId
        mounted?.rerender()
      },
      toggleSidebar() {
        calls.push({ kind: 'toggleSidebar' })
        collapsed = !collapsed
        mounted?.rerender()
      },
    },
    locale: {
      register(ns, dicts) {
        localeDicts.set(ns, dicts)
        return () => localeDicts.delete(ns)
      },
      bind(ns) {
        return (key) => localeDicts.get(ns)?.[currentLocale]?.[key] ?? key
      },
      subscribe(fn) {
        localeListeners.add(fn)
        return () => localeListeners.delete(fn)
      },
    },
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') cleanups.push(dispose)
    },
  }

  let plugin
  const windowObj = {
    __ModuleLoader__: {
      load(spec) {
        plugin = spec.factory((name) => {
          assert.equal(name, 'react')
          return React
        })
      },
    },
    setTimeout() { return 1 },
    clearTimeout() {},
    addEventListener(type, fn) {
      const set = windowListeners.get(type) ?? new Set()
      set.add(fn)
      windowListeners.set(type, set)
    },
    removeEventListener(type, fn) {
      windowListeners.get(type)?.delete(fn)
    },
    dispatchEvent(event) {
      calls.push({ kind: 'windowEvent', type: event.type, detail: event.detail })
      for (const fn of windowListeners.get(event.type) ?? []) fn(event)
      return true
    },
  }

  const head = {
    querySelector(selector) {
      const match = /^style\[data-plugin-css="([^"]+)"\]$/.exec(selector)
      return match ? (styles.get(match[1]) ?? null) : null
    },
    querySelectorAll() { return [] },
    append(el) {
      const cssId = el.attrs?.['data-plugin-css']
      if (cssId) styles.set(cssId, el)
    },
  }

  const docObj = {
    title: 'Phytory 禾络',
    head,
    createElement(tag) {
      return {
        tag,
        attrs: {},
        textContent: '',
        setAttribute(k, v) { this.attrs[k] = String(v) },
        getAttribute(k) { return this.attrs[k] ?? null },
      }
    },
    addEventListener(type, fn) {
      const set = documentListeners.get(type) ?? new Set()
      set.add(fn)
      documentListeners.set(type, set)
    },
    removeEventListener(type, fn) {
      documentListeners.get(type)?.delete(fn)
    },
  }

  const script = new Script(source, {
    filename: 'workbench/dsh/client.js',
    importModuleDynamically: vmConstants.USE_MAIN_CONTEXT_DEFAULT_LOADER,
  })

  const storage = new Map()
  script.runInNewContext({
    window: windowObj,
    document: docObj,
    AbortController,
    AbortSignal,
    CustomEvent: class CustomEvent {
      constructor(type, init = {}) {
        this.type = type
        this.detail = init.detail
      }
    },
    console: { warn() {}, info() {}, error() {} },
    performance: { now: () => 0 },
    localStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => { storage.set(key, String(value)) },
    },
    location: { search: '' },
    URLSearchParams,
    URL,
    async fetch(url, fetchOptions) {
      if (url === '/thoughtdag/api/workbench/state/workspace-onboarding') {
        if (fetchOptions?.method === 'PUT') {
          const body = JSON.parse(fetchOptions.body)
          defaultWorkspaceId = body.defaultWorkspaceId ?? null
          calls.push({ kind: 'putOnboarding', url, body })
          return {
            ok: true,
            status: 200,
            async json() { return body },
          }
        }
        calls.push({ kind: 'getOnboarding', url })
        return {
          ok: true,
          status: 200,
          async json() { return { defaultWorkspaceId } },
        }
      }
      return { ok: true, status: 200, async json() { return { extensions: [] } } }
    },
  })

  activeWorkbenchRunId = runId
  try {
    plugin.apply(ctx)
  } finally {
    activeWorkbenchRunId = null
  }

  const sidebarEntry = (slotEntries.get('sidebar') ?? [])[0]
  assert.ok(sidebarEntry, 'sidebar slot must be registered')

  const useSessions = (selector) => selector(sessionSnapshot)
  const useWorkspaces = (selector) => selector({
    items: workspaceItems,
    archivedSessionIds,
    pinnedSessionIds,
  })

  const injectedCache = new WeakMap()
  const renderSlot = (slotName, slotProps = {}, slotOpts = {}) => {
    const entries = [...(slotEntries.get(slotName) ?? [])]
    if (slotOpts.only) {
      const target = entries.find(e => e.options?.id === slotOpts.only)
      return target ? React.createElement(target.component, slotProps) : (slotOpts.fallback ?? null)
    }
    if (entries.length === 0) return slotOpts.fallback ?? null
    entries.sort((a, b) => (a.options?.priority ?? 0) - (b.options?.priority ?? 0))
    const winner = entries[0]
    let injected = injectedCache.get(winner)
    if (!injected) {
      injected = typeof winner.options?.inject === 'function' ? winner.options.inject() : {}
      injectedCache.set(winner, injected)
    }
    const extra = slotName === 'sidebar.workspaces' ? { useSessions, useWorkspaces } : {}
    return React.createElement(winner.component, { ...extra, ...injected, ...slotProps })
  }

  mounted = options.mount === 'workspaces'
    ? mount(() => renderSlot('sidebar.workspaces', { wide: true, ...(options.workspacesProps ?? {}) }))
    : options.mount === 'hero-mark'
      ? mount(() => renderSlot('conversation.hero.brand.mark', options.slotProps ?? {}))
      : mount(() => React.createElement(sidebarEntry.component, {
        collapsed,
        usePanelInfo: (selector) => selector({ activePanelId: activePanel }),
        renderSlot,
      }))

  t.after(() => {
    mounted.unmount()
    for (const cleanup of cleanups.reverse()) cleanup?.()
    workbenchProviders.delete(runId)
  })

  await mounted.flush()

  return {
    tree: () => mounted.tree(),
    rerender: () => mounted.rerender(),
    flush: (turns) => mounted.flush(turns),
    calls,
    focusLog: mounted.focusLog,
    styles,
    windowListeners,
    documentListeners,
    get activePanel() { return activePanel },
    get collapsed() { return collapsed },
    setActivePanel(panelId) { activePanel = panelId; return mounted.rerender() },
    setCollapsed(next) { collapsed = next; return mounted.rerender() },
    setLocale(next) {
      currentLocale = next
      for (const fn of localeListeners) fn()
      return mounted.rerender()
    },
    setWorkspaces(next) { workspaceItems = next; return mounted.rerender() },
    setDefaultWorkspace(nextId) { defaultWorkspaceId = nextId },
    setWorkbenchMode(patch) {
      Object.assign(workbenchMode, patch)
      notifyMode()
      return mounted.rerender()
    },
    dispatchWindowEvent(type, detail) {
      for (const fn of windowListeners.get(type) ?? []) fn({ type, detail })
      return mounted.rerender()
    },
    dispatchDocumentEvent(type, event) {
      for (const fn of documentListeners.get(type) ?? []) fn(event)
      return mounted.rerender()
    },
    setActiveProject(id) {
      activeProjectId = id
      for (const fn of bridgeListeners) fn()
      return mounted.rerender()
    },
    resolveWorkbench() { resolveDeferredWorkbench?.() },
    rejectWorkbench(err) { rejectDeferredWorkbench?.(err) },
  }
}
mountSidebar.seq = 0

test('default canvas view removes permanent .dsh-td-sidebar-home button and CSS with zero top return-button footprint', async t => {
  const s = await mountSidebar(t, { activePanel: 'native-workbench', collapsed: false })

  assert.equal(findOne(s.tree(), n => hasClass(n, 'dsh-td-sidebar-home')), null,
    'permanent .dsh-td-sidebar-home button must be removed')
  assert.equal(findOne(s.tree(), n => 'data-td-sidebar-return' in n.props), null,
    'conditional return bar must not render on default canvas view')

  // Also verify zero return-button footprint when collapsed on default canvas view
  s.setCollapsed(true)
  assert.equal(findOne(s.tree(), n => hasClass(n, 'dsh-td-sidebar-home')), null)
  assert.equal(findOne(s.tree(), n => 'data-td-sidebar-return' in n.props), null)

  // Verify permanent .dsh-td-sidebar-home CSS rules are removed
  const css = s.styles.get('dsh-thoughtdag/workspaces.css')?.textContent ?? ''
  assert.equal(css.includes('.dsh-td-sidebar-home'), false,
    'stale .dsh-td-sidebar-home CSS rules must be removed')
})

test('brand mark and wordmark act as a sibling home button in expanded and collapsed states without affecting collapse toggle focus', async t => {
  const s = await mountSidebar(t, { activePanel: 'host-chat', collapsed: false, locale: 'zh' })

  const brandBar = findOne(s.tree(), n => hasClass(n, 'dsh-td-sidebar-brand'))
  assert.ok(brandBar, 'brand header container must render')

  const toggleBtn = findOne(brandBar, n => n.tag === 'button' && 'data-td-sidebar-toggle' in n.props)
  assert.ok(toggleBtn, 'collapse toggle button must render')

  const brandBtn = findOne(brandBar, n => n.tag === 'button' && !('data-td-sidebar-toggle' in n.props))
  assert.ok(brandBtn, 'brand mark and wordmark must be rendered inside a clickable button')
  assert.equal(brandBtn.props.type, 'button')
  assert.equal(brandBtn.parent, brandBar, 'brand button must be a direct child of .dsh-td-sidebar-brand')
  assert.equal(toggleBtn.parent, brandBar, 'collapse toggle must remain a direct sibling of the brand button')
  assert.equal(findOne(brandBtn, n => n === toggleBtn), null, 'collapse toggle must never be nested inside brand button')

  // Verify mark + wordmark live inside the brand button and brand module loaded
  const markWrap = findOne(brandBtn, n => hasClass(n, 'dsh-td-sidebar-mark'))
  const markImg = findOne(markWrap, c => c.tag === 'img' && 'data-phytory-mark' in c.props)
  assert.ok(markImg, 'brand button must contain the Phytory brand mark')
  assert.equal(markImg.props.alt, 'Phytory 禾络')
  assert.equal('title' in markImg.props, false,
    'sidebar brand mark <img> must omit title so it does not override the brand button localized tooltip')
  const wordmark = findOne(brandBtn, n => hasClass(n, 'dsh-td-sidebar-wordmark'))
  assert.ok(wordmark, 'brand button must contain the wordmark')
  assert.equal(textOf(wordmark), 'Phytory禾络')
  assert.equal(wordmark.props.hidden, false)

  // Accessible name & aria-current when off canvas (zh + en)
  assert.equal(brandBtn.props['aria-label'], '返回画布工作台')
  assert.equal(brandBtn.props.title, '返回画布工作台')
  assert.equal(brandBtn.props['aria-current'], undefined)
  s.setLocale('en')
  const brandBtnEn = findOne(s.tree(), n => n.tag === 'button' && n.parent && hasClass(n.parent, 'dsh-td-sidebar-brand') && !('data-td-sidebar-toggle' in n.props))
  assert.equal(brandBtnEn.props['aria-label'], 'Back to canvas workbench')
  assert.equal(brandBtnEn.props.title, 'Back to canvas workbench')
  s.setLocale('zh')

  // Clicking brand button in expanded state opens canvas and selects workbench panel
  brandBtn.props.onClick()
  await s.flush()
  assert.deepEqual(
    s.calls.filter(c => c.kind === 'openCanvas' || c.kind === 'selectPanel'),
    [{ kind: 'openCanvas' }, { kind: 'selectPanel', panelId: 'native-workbench' }],
  )
  assert.equal(s.activePanel, 'native-workbench')
  const activeBrandBtn = findOne(s.tree(), n => n.tag === 'button' && n.parent && hasClass(n.parent, 'dsh-td-sidebar-brand') && !('data-td-sidebar-toggle' in n.props))
  assert.equal(activeBrandBtn.props['aria-current'], 'page')

  // Collapsing preserves focus on toggleRef and accessibility attributes
  s.focusLog.length = 0
  const currentToggle = findOne(s.tree(), n => n.tag === 'button' && 'data-td-sidebar-toggle' in n.props)
  assert.equal(currentToggle.props['aria-expanded'], true)
  currentToggle.props.onClick()
  await s.flush()
  assert.equal(s.collapsed, true)
  assert.ok(s.focusLog.length >= 1, 'collapsing sidebar must focus toggleRef')
  assert.ok(s.focusLog.every(el => 'data-td-sidebar-toggle' in el.props),
    'focus must land exclusively on the collapse toggle button')
  const collapsedToggle = findOne(s.tree(), n => n.tag === 'button' && 'data-td-sidebar-toggle' in n.props)
  assert.equal(collapsedToggle.props['aria-expanded'], false)
  assert.equal(collapsedToggle.props['aria-label'], '展开侧边栏')

  // Clicking brand button in collapsed state returns to canvas WITHOUT expanding sidebar
  s.setActivePanel('host-settings')
  s.calls.length = 0
  const collapsedBrandBtn = findOne(s.tree(), n => n.tag === 'button' && n.parent && hasClass(n.parent, 'dsh-td-sidebar-brand') && !('data-td-sidebar-toggle' in n.props))
  assert.ok(collapsedBrandBtn, 'brand button must remain rendered when collapsed')
  assert.equal(isHiddenInTree(collapsedBrandBtn), false)
  const collapsedMarkImg = findOne(collapsedBrandBtn, c => c.tag === 'img' && 'data-phytory-mark' in c.props)
  assert.ok(collapsedMarkImg, 'collapsed brand button must render the Phytory brand mark')
  assert.equal('title' in collapsedMarkImg.props, false,
    'collapsed sidebar brand mark <img> must omit title so button tooltip remains localized')
  assert.equal(findOne(collapsedBrandBtn, n => hasClass(n, 'dsh-td-sidebar-wordmark')).props.hidden, true)
  collapsedBrandBtn.props.onClick()
  await s.flush()
  assert.equal(s.collapsed, true, 'clicking brand button in collapsed mode must not expand the sidebar')
  assert.deepEqual(
    s.calls.filter(c => c.kind === 'openCanvas' || c.kind === 'selectPanel' || c.kind === 'toggleSidebar'),
    [{ kind: 'openCanvas' }, { kind: 'selectPanel', panelId: 'native-workbench' }],
  )

  // conversation.hero.brand.mark keeps default BrandMark title attribute unchanged
  const hero = await mountSidebar(t, { mount: 'hero-mark' })
  const heroImg = findOne(hero.tree(), c => c.tag === 'img' && 'data-phytory-mark' in c.props)
  assert.ok(heroImg, 'conversation hero brand mark must render <img>')
  assert.equal(heroImg.props.title, 'Phytory 禾络',
    'conversation.hero.brand.mark must preserve default BrandMark title')
})

test('brand button surfaces an inline role="alert" error when workbench module fails to load', async t => {
  const s = await mountSidebar(t, {
    activePanel: 'host-chat',
    collapsed: false,
    workbenchLoadMode: 'reject',
    workbenchError: new Error('workbench chunk offline'),
  })

  const brandBtn = findOne(s.tree(), n => n.tag === 'button' && n.parent && hasClass(n.parent, 'dsh-td-sidebar-brand') && !('data-td-sidebar-toggle' in n.props))
  assert.ok(brandBtn, 'brand button must render even if workbench bundle failed')
  brandBtn.props.onClick()
  await s.flush()

  const alert = findOne(s.tree(), n => n.props?.role === 'alert' && textOf(n).includes('workbench chunk offline'))
  assert.ok(alert, 'loadWorkbench failure must render an inline role="alert" error')
  assert.deepEqual(s.calls.filter(c => c.kind === 'selectPanel'), [])
})

test('conditional return bar renders directly below brand bar only when off-canvas and expanded, with no Esc badge or global Esc listener', async t => {
  const s = await mountSidebar(t, { activePanel: 'host-chat', collapsed: false, locale: 'zh' })

  const aside = s.tree()
  const brandIndex = aside.children.findIndex(n => hasClass(n, 'dsh-td-sidebar-brand'))
  const returnIndex = aside.children.findIndex(n => 'data-td-sidebar-return' in (n?.props ?? {}))
  assert.ok(brandIndex >= 0, 'brand bar must render')
  assert.equal(returnIndex, brandIndex + 1, 'conditional return bar must sit directly below .dsh-td-sidebar-brand')

  const returnBar = aside.children[returnIndex]
  assert.equal(returnBar.tag, 'button')
  assert.equal(returnBar.props.type, 'button')
  assert.equal(hasClass(returnBar, 'dsh-td-sidebar-return'), true)

  // Left-arrow SVG icon + localized zh/en label, no Esc badge
  const arrowPath = findOne(returnBar, n => n.tag === 'path' && n.props.d === 'M19 12H5m6-6l-6 6 6 6')
  assert.ok(arrowPath, 'conditional return bar must include left-arrow SVG icon')
  assert.equal(textOf(returnBar), '返回画布工作台')
  assert.equal(findOne(returnBar, n => n.tag === 'kbd'), null, 'must not render an Esc <kbd> badge')
  assert.equal(/esc/i.test(textOf(returnBar)), false, 'must not include Esc text')

  // No global keydown/Escape listener registered
  assert.equal(s.windowListeners.get('keydown')?.size ?? 0, 0, 'must not register a global window keydown listener')
  assert.equal(s.documentListeners.get('keydown')?.size ?? 0, 0, 'must not register a document keydown listener when menu is closed')

  // English localization
  s.setLocale('en')
  const returnBarEn = findOne(s.tree(), n => 'data-td-sidebar-return' in n.props)
  assert.equal(textOf(returnBarEn), 'Back to canvas workbench')
  s.setLocale('zh')

  // Collapsed off-canvas must hide/omit conditional return bar
  s.setCollapsed(true)
  assert.equal(findOne(s.tree(), n => 'data-td-sidebar-return' in n.props), null,
    'conditional return bar must not render when sidebar is collapsed')

  // Expanding again off-canvas restores the bar; clicking returns to canvas and removes the bar
  s.setCollapsed(false)
  const activeReturnBar = findOne(s.tree(), n => 'data-td-sidebar-return' in n.props)
  assert.ok(activeReturnBar)
  activeReturnBar.props.onClick()
  await s.flush()
  assert.deepEqual(
    s.calls.filter(c => c.kind === 'openCanvas' || c.kind === 'selectPanel'),
    [{ kind: 'openCanvas' }, { kind: 'selectPanel', panelId: 'native-workbench' }],
  )
  assert.equal(s.activePanel, 'native-workbench')
  assert.equal(findOne(s.tree(), n => 'data-td-sidebar-return' in n.props), null,
    'conditional return bar must disappear once back on the canvas panel')

  // Stylesheet defines light & dark rules for brand button and conditional return bar with Botanical tokens (no purple)
  const css = s.styles.get('dsh-thoughtdag/workspaces.css')?.textContent ?? ''
  assert.ok(css.includes('.dsh-td-sidebar-brand-btn'), 'CSS must style .dsh-td-sidebar-brand-btn')
  assert.ok(css.includes('.dsh-td-sidebar-return'), 'CSS must style .dsh-td-sidebar-return')
  assert.ok(css.includes('[data-ds-dark-theme] .dsh-td-sidebar'), 'CSS must include dark theme overrides')
  assert.equal(/#6b5ce7|#efedf5/i.test(css), false, 'new return CSS must not contain banned purple tokens')
})

test('simultaneous collapsible Canvas and Session sections stay inside native-workbench and retain host-chat escape hatch in overflow menu', async t => {
  const now = Date.now()
  const s = await mountSidebar(t, {
    activePanel: 'host-chat',
    collapsed: false,
    locale: 'zh',
    workspaces: [
      { workspaceId: 'ws-alpha', title: '实验性能分析', path: '/tmp/ws-alpha', sessionIds: ['sess-1'] },
    ],
    defaultWorkspaceId: 'ws-alpha',
    projects: [
      { id: 'proj-alpha', name: '延迟突增排查｜根因定位', archived: false, workspaceId: 'ws-alpha' },
      { id: 'proj-unbound', name: '本地吞吐基线｜未绑定', archived: false, workspaceId: null },
    ],
    sessions: {
      ids: ['sess-1'],
      byId: {
        'sess-1': { id: 'sess-1', title: '批量查询延迟分析', updatedAt: now - 1000, cwd: '/tmp/ws-alpha' },
      },
    },
    associations: [
      { projectId: 'proj-alpha', projectName: '延迟突增排查｜根因定位', sessionId: 'sess-1', source: 'reference', lifecycle: 'active', associationState: 'recorded' },
    ],
  })

  // Mutually exclusive tabs are retired; both Canvas and Session sections are simultaneously visible
  assert.equal(findOne(s.tree(), n => 'data-td-browser-tab' in (n?.props ?? {})), null,
    'mutually exclusive canvas/sessions tabs must be removed')
  const canvasesToggle = findOne(s.tree(), n => n.props?.['data-td-section-toggle'] === 'canvases')
  const sessionsToggle = findOne(s.tree(), n => n.props?.['data-td-section-toggle'] === 'sessions')
  assert.ok(canvasesToggle && sessionsToggle, 'both collapsible Canvas and Session sections must render simultaneously')
  assert.match(textOf(canvasesToggle), /画布 \(2\)/)
  assert.match(textOf(sessionsToggle), /会话 \(1\)/)
  assert.equal(canvasesToggle.props['aria-expanded'], 'true')
  assert.equal(sessionsToggle.props['aria-expanded'], 'true')

  // Unbound canvas carries 未绑定 tag; canvas-linked session carries 关联画布 tag
  assert.equal(textOf(findOne(s.tree(), n => n.props?.['data-td-canvas-unbound'] === 'proj-unbound')), '未绑定')
  assert.equal(findOne(s.tree(), n => n.props?.['data-td-canvas-unbound'] === 'proj-alpha'), null)
  assert.equal(textOf(findOne(s.tree(), n => n.props?.['data-td-session-canvas-linked'] === 'sess-1')), '关联画布')

  // Clicking a session row selects native-workbench and calls openSessionMode (NEVER selectPanel(null) or openHostSession)
  const sessionBtn = findOne(s.tree(), n => n.props?.['data-td-session'] === 'sess-1')
  assert.ok(sessionBtn, 'session row must render')
  sessionBtn.props.onClick()
  await s.flush()
  assert.equal(s.activePanel, 'native-workbench')
  assert.deepEqual(
    s.calls.filter(c => c.kind === 'selectPanel' || c.kind === 'openSessionMode' || c.kind === 'openHostSession'),
    [
      { kind: 'selectPanel', panelId: 'native-workbench' },
      { kind: 'openSessionMode', sessionId: 'sess-1', options: { workspaceId: 'ws-alpha' } },
    ],
  )

  // Overflow menu ⋯ retains explicit escape hatch 「在宿主原会话中打开」
  s.calls.length = 0
  const moreBtn = findOne(s.tree(), n => n.props?.['data-td-session-more'] === 'sess-1')
  moreBtn.props.onClick()
  await s.flush()
  const openInHostItem = findOne(s.tree(), n => n.props?.['data-td-action'] === 'open-in-host')
  assert.ok(openInHostItem, 'session ⋯ menu must keep 「在宿主原会话中打开」 escape hatch')
  assert.equal(textOf(openInHostItem), '在宿主原会话中打开')
  openInHostItem.props.onClick()
  await s.flush()
  assert.deepEqual(
    s.calls.filter(c => c.kind === 'openHostSession' || c.kind === 'selectPanel'),
    [
      { kind: 'openHostSession', id: 'sess-1' },
      { kind: 'selectPanel', panelId: null },
    ],
  )

  // Clicking a canvas row still selects native-workbench and switches project
  s.setActivePanel('host-chat')
  s.calls.length = 0
  const projectRow = findOne(s.tree(), n => n.props?.['data-td-project'] === 'proj-alpha')
  assert.ok(projectRow, 'existing canvas row must render')
  projectRow.props.onClick()
  await s.flush()
  assert.equal(s.activePanel, 'native-workbench')
  assert.deepEqual(
    s.calls.filter(c => c.kind === 'selectPanel' || c.kind === 'switchProject'),
    [{ kind: 'selectPanel', panelId: 'native-workbench' }, { kind: 'switchProject', id: 'proj-alpha' }],
  )

  // Collapsing and expanding each section independently toggles its body hidden state
  findOne(s.tree(), n => n.props?.['data-td-section-toggle'] === 'canvases').props.onClick()
  await s.flush()
  assert.equal(findOne(s.tree(), n => n.props?.['data-td-section-body'] === 'canvases').props.hidden, true)
  assert.equal(findOne(s.tree(), n => n.props?.['data-td-section-body'] === 'sessions').props.hidden, false)
  findOne(s.tree(), n => n.props?.['data-td-section-toggle'] === 'canvases').props.onClick()
  await s.flush()

  // English localization for sections and badges
  s.setLocale('en')
  assert.match(textOf(findOne(s.tree(), n => n.props?.['data-td-section-toggle'] === 'canvases')), /Canvases \(2\)/)
  assert.match(textOf(findOne(s.tree(), n => n.props?.['data-td-section-toggle'] === 'sessions')), /Sessions \(1\)/)
  assert.equal(textOf(findOne(s.tree(), n => n.props?.['data-td-canvas-unbound'] === 'proj-unbound')), 'Unbound')
  assert.equal(textOf(findOne(s.tree(), n => n.props?.['data-td-session-canvas-linked'] === 'sess-1')), 'Canvas linked')

  // Deferred bridge hydration: clicking a session selects native-workbench immediately and calls openSessionMode once hydrated
  const deferred = await mountSidebar(t, {
    activePanel: 'host-chat',
    collapsed: false,
    workbenchLoadMode: 'deferred',
    sessions: {
      ids: ['sess-defer'],
      byId: { 'sess-defer': { id: 'sess-defer', title: '延迟加载会话', updatedAt: now } },
    },
  })
  const deferredSessionRow = findOne(deferred.tree(), n => n.props?.['data-td-session'] === 'sess-defer')
  deferredSessionRow.props.onClick()
  await deferred.flush()
  assert.equal(deferred.activePanel, 'native-workbench', 'selectPanel must run immediately even before bridge hydration')
  assert.deepEqual(deferred.calls.filter(c => c.kind === 'openSessionMode'), [])

  deferred.resolveWorkbench()
  await deferred.flush()
  assert.deepEqual(
    deferred.calls.filter(c => c.kind === 'openSessionMode'),
    [{ kind: 'openSessionMode', sessionId: 'sess-defer', options: {} }],
  )

  // Sample corpus row still returns to workbench panel
  const corpus = await mountSidebar(t, {
    activePanel: 'host-settings',
    collapsed: false,
    source: 'corpus',
    projects: [],
  })
  const corpusRow = findOne(corpus.tree(), n => 'data-td-corpus' in n.props)
  assert.ok(corpusRow, 'sample corpus row must render when source is corpus')
  corpusRow.props.onClick()
  await corpus.flush()
  assert.equal(corpus.activePanel, 'native-workbench')
})

test('shared sidebar surfaces an inline role="alert" error when loadWorkbench rejects and guards selectPanel failures', async t => {
  const failed = await mountSidebar(t, {
    activePanel: 'host-chat',
    collapsed: false,
    workbenchLoadMode: 'reject',
    workbenchError: new Error('session chunk unreachable'),
    sessions: {
      ids: ['sess-err'],
      byId: { 'sess-err': { id: 'sess-err', title: '异常测试会话', updatedAt: Date.now() } },
    },
  })

  const sessionBtn = findOne(failed.tree(), n => n.props?.['data-td-session'] === 'sess-err')
  assert.ok(sessionBtn, 'session row must render')
  sessionBtn.props.onClick()
  await failed.flush()

  const alert = findOne(failed.tree(), n => n.props?.role === 'alert' && textOf(n).includes('session chunk unreachable'))
  assert.ok(alert, 'clicking session when loadWorkbench() rejects must surface an inline role="alert" error')

  // Guarded selectPanel failure in CanvasSidebar returnToCanvas must not surface a spurious homeError after openCanvas succeeds
  const noPanelMode = await mountSidebar(t, {
    activePanel: 'host-chat',
    collapsed: false,
    selectPanelThrows: true,
  })
  const brandBtn = findOne(noPanelMode.tree(), n => 'data-td-sidebar-brand-home' in n.props)
  brandBtn.props.onClick()
  await noPanelMode.flush()
  assert.deepEqual(noPanelMode.calls.filter(c => c.kind === 'openCanvas'), [{ kind: 'openCanvas' }])
  assert.equal(findOne(noPanelMode.tree(), n => n.tag === 'p' && n.props?.role === 'alert'), null,
    'selectPanel throwing when host has no panel mode must be safely caught without surfacing an error')
})

test('persistent top workspace switcher filters canvases and sessions, syncs bridge filter, and toggles inline management', async t => {
  const now = Date.now()
  const s = await mountSidebar(t, {
    activePanel: 'native-workbench',
    collapsed: false,
    locale: 'zh',
    workspaces: [
      { workspaceId: 'ws-1', title: '玉米干旱胁迫实验', path: '/tmp/ws-1', sessionIds: ['s-1'] },
      { workspaceId: 'ws-2', title: '小麦抗锈病', path: '/tmp/ws-2', sessionIds: ['s-2'] },
    ],
    defaultWorkspaceId: 'ws-1',
    projects: [
      { id: 'c-1', name: '干旱画布', archived: false, workspaceId: 'ws-1' },
      { id: 'c-2', name: '锈病画布', archived: false, workspaceId: 'ws-2' },
      { id: 'c-unbound', name: '通用草稿', archived: false, workspaceId: null },
    ],
    sessions: {
      ids: ['s-1', 's-2', 's-cwd'],
      byId: {
        's-1': { id: 's-1', title: '干旱指标分析', updatedAt: now - 1000, cwd: '/tmp/ws-1' },
        's-2': { id: 's-2', title: '锈病转录组对照', updatedAt: now - 2000, cwd: '/tmp/ws-2' },
        's-cwd': { id: 's-cwd', title: '按路径匹配会话', updatedAt: now - 3000, cwd: '/tmp/ws-2/subdir' },
      },
    },
    pinnedSessionIds: ['s-1'],
    createSession: async () => ({ sessionId: 's-new-1' }),
  })

  const section = findOne(s.tree(), n => n.tag === 'section' && 'data-td-workspaces' in n.props)
  assert.ok(section, 'workspaces browser section must render')

  // Order: persistent workspace switcher -> single shared search -> scroll (Canvases + Sessions)
  const switcherIdx = section.children.findIndex(n => n?.props && 'data-td-workspace-switcher' in n.props)
  const searchIdx = section.children.findIndex(n => hasClass(n, 'dsh-td-ws-search-wrap'))
  const scrollIdx = section.children.findIndex(n => hasClass(n, 'dsh-td-ws-scroll'))
  assert.equal(switcherIdx, 0, 'persistent workspace switcher must sit at the top')
  assert.equal(searchIdx, switcherIdx + 1, 'shared search input must sit directly below workspace switcher')
  assert.equal(scrollIdx, searchIdx + 1, 'scrollable Canvas & Session sections must follow search')

  // Default workspace ws-1 is initially selected: shows c-1 + c-unbound (tagged 未绑定) and s-1 (pinned), hides c-2 & s-2
  const filterSelect = findOne(s.tree(), n => 'data-td-workspace-filter' in n.props)
  assert.equal(filterSelect.props.value, 'ws-1')
  assert.ok(findOne(s.tree(), n => n.props?.['data-td-project'] === 'c-1'))
  assert.ok(findOne(s.tree(), n => n.props?.['data-td-project'] === 'c-unbound'))
  assert.equal(findOne(s.tree(), n => n.props?.['data-td-project'] === 'c-2'), null)
  assert.ok(findOne(s.tree(), n => n.props?.['data-td-session'] === 's-1'))
  assert.equal(findOne(s.tree(), n => n.props?.['data-td-session'] === 's-2'), null)

  // Switch filter to ws-2 -> syncs via sidebarBridge.setWorkspaceFilter, shows c-2 + c-unbound and s-2 + s-cwd (cwd match)
  filterSelect.props.onChange({ target: { value: 'ws-2' } })
  await s.flush()
  assert.deepEqual(
    s.calls.filter(c => c.kind === 'setWorkspaceFilter'),
    [{ kind: 'setWorkspaceFilter', workspaceId: 'ws-2' }],
  )
  assert.ok(findOne(s.tree(), n => n.props?.['data-td-project'] === 'c-2'))
  assert.ok(findOne(s.tree(), n => n.props?.['data-td-project'] === 'c-unbound'))
  assert.equal(findOne(s.tree(), n => n.props?.['data-td-project'] === 'c-1'), null)
  assert.ok(findOne(s.tree(), n => n.props?.['data-td-session'] === 's-2'))
  assert.ok(findOne(s.tree(), n => n.props?.['data-td-session'] === 's-cwd'))
  assert.equal(findOne(s.tree(), n => n.props?.['data-td-session'] === 's-1'), null)

  // Switch filter to '' (全部工作区) -> shows all canvases and all sessions
  findOne(s.tree(), n => 'data-td-workspace-filter' in n.props).props.onChange({ target: { value: '' } })
  await s.flush()
  assert.ok(findOne(s.tree(), n => n.props?.['data-td-project'] === 'c-1'))
  assert.ok(findOne(s.tree(), n => n.props?.['data-td-project'] === 'c-2'))
  assert.ok(findOne(s.tree(), n => n.props?.['data-td-session'] === 's-1'))
  assert.ok(findOne(s.tree(), n => n.props?.['data-td-session'] === 's-2'))

  // Single shared search filters both Canvases and Sessions simultaneously
  const searchInput = findOne(s.tree(), n => 'data-td-workspaces-search' in n.props)
  assert.equal(searchInput.props.placeholder, '搜索画布或会话')
  searchInput.props.onChange({ target: { value: '干旱' } })
  await s.flush()
  assert.ok(findOne(s.tree(), n => n.props?.['data-td-project'] === 'c-1'))
  assert.equal(findOne(s.tree(), n => n.props?.['data-td-project'] === 'c-2'), null)
  assert.ok(findOne(s.tree(), n => n.props?.['data-td-session'] === 's-1'))
  assert.equal(findOne(s.tree(), n => n.props?.['data-td-session'] === 's-2'), null)

  // Clicking + 新会话 creates session and opens in Session Mode inside native-workbench (NEVER selectPanel(null))
  s.calls.length = 0
  const addSessionBtn = findOne(s.tree(), n => 'data-td-session-add' in n.props)
  addSessionBtn.props.onClick()
  await s.flush()
  assert.ok(s.calls.some(c => c.kind === 'createSession'))
  assert.deepEqual(
    s.calls.filter(c => c.kind === 'selectPanel' || c.kind === 'openSessionMode'),
    [
      { kind: 'selectPanel', panelId: 'native-workbench' },
      { kind: 'openSessionMode', sessionId: 's-new-1', options: { workspaceId: 'ws-1', createNew: false } },
    ],
  )
  assert.equal(s.calls.some(c => c.kind === 'openHostSession'), false)

  // Inline 管理 toggle opens/closes management panel with bounded scroll
  assert.equal(findOne(s.tree(), n => 'data-td-workspace-management' in n.props), null)
  const manageBtn = findOne(s.tree(), n => 'data-td-workspace-manage-toggle' in n.props)
  manageBtn.props.onClick()
  await s.flush()
  assert.ok(findOne(s.tree(), n => 'data-td-workspace-management' in n.props))
  findOne(s.tree(), n => 'data-td-workspace-manage-toggle' in n.props).props.onClick()
  await s.flush()
  assert.equal(findOne(s.tree(), n => 'data-td-workspace-management' in n.props), null)

  // Verify bounded height, flex:none, internal scroll, and Botanical light/dark tokens
  const css = s.styles.get('dsh-thoughtdag/workspaces.css')?.textContent ?? ''
  const manageRule = /\.dsh-td-ws-manage\{([^}]*)\}/.exec(css)?.[1] ?? ''
  assert.ok(manageRule.includes('flex:none'), '.dsh-td-ws-manage must set flex:none so it cannot crush .dsh-td-ws-scroll')
  assert.ok(/max-height:/.test(manageRule), '.dsh-td-ws-manage must set a bounded max-height')
  assert.ok(/overflow(-y)?:auto/.test(manageRule), '.dsh-td-ws-manage must scroll internally vertically')
  assert.ok(css.includes('--td-card:') && css.includes('--td-badge-bg:') && css.includes('--td-badge-border:'),
    'CSS must define Botanical card and badge tokens')
  const darkBlock = /\[data-ds-dark-theme\]\s*\.dsh-td-sidebar\s*,\s*\[data-ds-dark-theme\]\s*\.dsh-td-ws\{([^}]*)\}/.exec(css)?.[1] ?? ''
  assert.ok(darkBlock.includes('--td-card:') && darkBlock.includes('--td-badge-bg:') && darkBlock.includes('--td-badge-ink:') && darkBlock.includes('--td-badge-border:'),
    'dark theme must define parity tokens for top workspace well and default badge on both .dsh-td-sidebar and .dsh-td-ws')
  assert.equal(/#6b5ce7|#efedf5/i.test(css), false, 'workspace management CSS must not introduce purple tokens')
})

test('top workspace switcher displays matched default workspace with localized badge and falls back to All workspaces when unset or unmatched', async t => {
  const matched = await mountSidebar(t, {
    activePanel: 'native-workbench',
    collapsed: false,
    locale: 'zh',
    workspaces: [
      { workspaceId: 'ws-a', title: '  番茄抗寒转录组主工作区  ', sessionIds: ['s-1', 's-2'] },
      { workspaceId: 'ws-b', title: '辅助对照工作区', sessionIds: [] },
    ],
    defaultWorkspaceId: 'ws-a',
  })

  const switcher = findOne(matched.tree(), n => 'data-td-workspace-switcher' in n.props)
  assert.ok(switcher, 'workspace switcher must render')
  assert.ok(findOne(switcher, n => n.tag === 'path' && n.props.d === 'M3 6h7l2 3h9v11H3z'),
    'switcher must include folder icon')
  const selectEl = findOne(switcher, n => 'data-td-workspace-filter' in n.props)
  assert.equal(selectEl.props.value, 'ws-a')
  assert.equal(textOf(selectEl.children.find(c => c?.props?.value === 'ws-a')), '番茄抗寒转录组主工作区')

  const summaryBadgeZh = findOne(switcher, n => 'data-td-workspace-summary-default' in n.props)
  assert.ok(summaryBadgeZh, 'switcher must render default badge when matched default workspace is active')
  assert.equal(textOf(summaryBadgeZh), '默认')

  // Open management panel to verify row badge localization too
  findOne(matched.tree(), n => 'data-td-workspace-manage-toggle' in n.props).props.onClick()
  await matched.flush()
  const rowBadgeZh = findOne(matched.tree(), n => 'data-td-workspace-default' in n.props)
  assert.equal(textOf(rowBadgeZh), '默认')

  // Switch locale to English: both switcher badge and row badge localize to Default
  matched.setLocale('en')
  assert.equal(textOf(findOne(matched.tree(), n => 'data-td-workspace-summary-default' in n.props)), 'Default')
  assert.equal(textOf(findOne(matched.tree(), n => 'data-td-workspace-default' in n.props)), 'Default')

  // Blank title falls back to workspaceId
  matched.setWorkspaces([{ workspaceId: 'ws-a', title: '   ', sessionIds: [] }])
  const blankSelect = findOne(matched.tree(), n => 'data-td-workspace-filter' in n.props)
  assert.equal(textOf(blankSelect.children.find(c => c?.props?.value === 'ws-a')), 'ws-a')
  assert.ok(findOne(matched.tree(), n => 'data-td-workspace-summary-default' in n.props))

  // Unmatched defaultWorkspaceId falls back to All workspaces ('') without default badge
  matched.setLocale('zh')
  matched.setWorkspaces([{ workspaceId: 'ws-other', title: '其他工作区', sessionIds: [] }])
  const unmatchedSelectZh = findOne(matched.tree(), n => 'data-td-workspace-filter' in n.props)
  assert.equal(unmatchedSelectZh.props.value, '')
  assert.equal(textOf(unmatchedSelectZh.children.find(c => c?.props?.value === '')), '全部工作区')
  assert.equal(findOne(matched.tree(), n => 'data-td-workspace-summary-default' in n.props), null)

  matched.setLocale('en')
  const unmatchedSelectEn = findOne(matched.tree(), n => 'data-td-workspace-filter' in n.props)
  assert.equal(textOf(unmatchedSelectEn.children.find(c => c?.props?.value === '')), 'All workspaces')
  assert.equal(findOne(matched.tree(), n => 'data-td-workspace-summary-default' in n.props), null)

  // Unset defaultWorkspaceId (null) falls back cleanly to All workspaces without default badge
  const unset = await mountSidebar(t, {
    activePanel: 'native-workbench',
    collapsed: false,
    locale: 'zh',
    workspaces: [{ workspaceId: 'ws-1', title: '研究工作区', sessionIds: [] }],
    defaultWorkspaceId: null,
  })
  assert.equal(findOne(unset.tree(), n => 'data-td-workspace-filter' in n.props).props.value, '')
  assert.equal(findOne(unset.tree(), n => 'data-td-workspace-summary-default' in n.props), null)
})

test('top workspace management preserves row actions, more menu, rename, delete dialog, and live default-workspace sync', async t => {
  const s = await mountSidebar(t, {
    activePanel: 'native-workbench',
    collapsed: false,
    locale: 'zh',
    workspaces: [
      { workspaceId: 'ws-1', title: '拟南芥代谢组', sessionIds: ['s-1', 's-2'] },
      { workspaceId: 'ws-2', title: '小麦抗锈病', sessionIds: ['s-3'] },
    ],
    defaultWorkspaceId: 'ws-1',
  })

  // Initial onboarding GET synced the top switcher to ws-1
  assert.ok(s.calls.some(c => c.kind === 'getOnboarding' && c.url === '/thoughtdag/api/workbench/state/workspace-onboarding'))
  const selectedFilter = () => findOne(s.tree(), n => 'data-td-workspace-filter' in n.props).props.value
  const summaryBadge = () => findOne(s.tree(), n => 'data-td-workspace-summary-default' in n.props)
  assert.equal(selectedFilter(), 'ws-1')
  assert.equal(textOf(summaryBadge()), '默认')

  // Open inline management panel via 管理 toggle
  findOne(s.tree(), n => 'data-td-workspace-manage-toggle' in n.props).props.onClick()
  await s.flush()

  // 1. Clicking a workspace row opens that workspace and syncs workspace filter
  const row2 = findOne(s.tree(), n => n.props?.['data-td-workspace'] === 'ws-2')
  assert.ok(row2, 'workspace row must render inside management panel')
  row2.props.onClick()
  await s.flush()
  assert.deepEqual(s.calls.filter(c => c.kind === 'openWorkspace'), [{ kind: 'openWorkspace', id: 'ws-2' }])
  assert.equal(selectedFilter(), 'ws-2')

  // 2. More menu on current default workspace disables ws-set-default with '已是默认工作区'
  const more1 = findOne(s.tree(), n => n.props?.['data-td-workspace-more'] === 'ws-1')
  more1.props.onClick()
  await s.flush()
  const menu1 = findOne(s.tree(), n => n.props?.['data-td-workspace-menu'] === 'ws-1')
  assert.ok(menu1, 'more menu must open for ws-1')
  const setDefault1 = findOne(menu1, n => n.props?.['data-td-action'] === 'ws-set-default')
  assert.equal(textOf(setDefault1), '已是默认工作区')
  assert.equal(setDefault1.props.disabled, true)
  assert.equal(textOf(findOne(menu1, n => n.props?.['data-td-action'] === 'ws-rename')), '重命名')
  assert.equal(textOf(findOne(menu1, n => n.props?.['data-td-action'] === 'ws-delete')), '移除工作区…')

  // 3. Switching default workspace via ws-2 row menu persists PUT, emits event, opens ws-2, and immediately updates top switcher
  s.calls.length = 0
  const more2 = findOne(s.tree(), n => n.props?.['data-td-workspace-more'] === 'ws-2')
  more2.props.onClick()
  await s.flush()
  const menu2 = findOne(s.tree(), n => n.props?.['data-td-workspace-menu'] === 'ws-2')
  const setDefault2 = findOne(menu2, n => n.props?.['data-td-action'] === 'ws-set-default')
  assert.equal(textOf(setDefault2), '设为默认工作区')
  assert.equal(setDefault2.props.disabled, false)
  setDefault2.props.onClick()
  await s.flush()

  const putCall = s.calls.find(c => c.kind === 'putOnboarding')
  assert.deepEqual(putCall, {
    kind: 'putOnboarding',
    url: '/thoughtdag/api/workbench/state/workspace-onboarding',
    body: { schemaVersion: 1, defaultWorkspaceId: 'ws-2', onboardingDismissed: true },
  })
  assert.ok(s.calls.some(c => c.kind === 'windowEvent' && c.type === 'wb-default-workspace-changed' && c.detail?.defaultWorkspaceId === 'ws-2'))
  assert.ok(s.calls.some(c => c.kind === 'openWorkspace' && c.id === 'ws-2'))
  assert.equal(selectedFilter(), 'ws-2')
  assert.equal(textOf(summaryBadge()), '默认')

  // Row default badge moved to ws-2
  const ws2Item = findOne(s.tree(), n => n.props?.['data-td-workspace-item'] === 'ws-2')
  const ws1Item = findOne(s.tree(), n => n.props?.['data-td-workspace-item'] === 'ws-1')
  assert.ok(findOne(ws2Item, n => 'data-td-workspace-default' in n.props))
  assert.equal(findOne(ws1Item, n => 'data-td-workspace-default' in n.props), null)

  // 4. External wb-default-workspace-changed event updates top switcher (switch back to ws-1, then clear)
  s.dispatchWindowEvent('wb-default-workspace-changed', { defaultWorkspaceId: 'ws-1' })
  await s.flush()
  assert.equal(selectedFilter(), 'ws-1')
  assert.equal(textOf(summaryBadge()), '默认')

  s.dispatchWindowEvent('wb-default-workspace-changed', { defaultWorkspaceId: null })
  await s.flush()
  assert.equal(selectedFilter(), '')
  assert.equal(summaryBadge(), null)

  // 5. Inline rename via more menu -> ws-rename
  findOne(s.tree(), n => n.props?.['data-td-workspace-more'] === 'ws-2').props.onClick()
  await s.flush()
  findOne(s.tree(), n => n.props?.['data-td-action'] === 'ws-rename').props.onClick()
  await s.flush()
  const renameInput = findOne(s.tree(), n => 'data-td-workspace-rename' in n.props)
  assert.ok(renameInput, 'ws-rename must reveal inline rename input')
  assert.equal(renameInput.props.value, '小麦抗锈病')
  renameInput.props.onChange({ target: { value: '小麦抗条锈病' } })
  await s.flush()
  const updatedInput = findOne(s.tree(), n => 'data-td-workspace-rename' in n.props)
  updatedInput.props.onKeyDown({ key: 'Enter', preventDefault() {} })
  await s.flush()
  assert.deepEqual(
    s.calls.filter(c => c.kind === 'renameWorkspace'),
    [{ kind: 'renameWorkspace', id: 'ws-2', title: '小麦抗条锈病' }],
  )
  assert.equal(findOne(s.tree(), n => 'data-td-workspace-rename' in n.props), null)

  // 6. Delete confirmation dialog via more menu -> ws-delete
  findOne(s.tree(), n => n.props?.['data-td-workspace-more'] === 'ws-2').props.onClick()
  await s.flush()
  findOne(s.tree(), n => n.props?.['data-td-action'] === 'ws-delete').props.onClick()
  await s.flush()
  const dialog = findOne(s.tree(), n => n.props?.['data-td-workspace-delete-dialog'] === 'ws-2')
  assert.ok(dialog, 'ws-delete must open workspace delete confirmation dialog')
  assert.equal(dialog.props.role, 'dialog')

  // Cancel closes dialog without calling delete
  findOne(dialog, n => 'data-td-workspace-delete-cancel' in n.props).props.onClick()
  await s.flush()
  assert.equal(findOne(s.tree(), n => 'data-td-workspace-delete-dialog' in n.props), null)
  assert.deepEqual(s.calls.filter(c => c.kind === 'deleteWorkspace'), [])

  // Confirm calls delete and closes dialog
  findOne(s.tree(), n => n.props?.['data-td-workspace-more'] === 'ws-2').props.onClick()
  await s.flush()
  findOne(s.tree(), n => n.props?.['data-td-action'] === 'ws-delete').props.onClick()
  await s.flush()
  findOne(s.tree(), n => 'data-td-workspace-delete-confirm' in n.props).props.onClick()
  await s.flush()
  assert.deepEqual(
    s.calls.filter(c => c.kind === 'deleteWorkspace'),
    [{ kind: 'deleteWorkspace', id: 'ws-2' }],
  )
  assert.equal(findOne(s.tree(), n => 'data-td-workspace-delete-dialog' in n.props), null)
})

test('collapsed sidebar rail replaces home button with workspace management folder icon that expands sidebar and opens inline management in sync', async t => {
  const s = await mountSidebar(t, {
    activePanel: 'host-chat',
    collapsed: true,
    locale: 'zh',
    workspaces: [
      { workspaceId: 'ws-1', title: '水稻耐盐主工作区', sessionIds: ['s-1'] },
    ],
    defaultWorkspaceId: 'ws-1',
  })

  const aside = s.tree()
  assert.equal(hasClass(aside, 'is-collapsed'), true)

  const brandIndex = aside.children.findIndex(n => hasClass(n, 'dsh-td-sidebar-brand'))
  const wsToggleIndex = aside.children.findIndex(n => 'data-td-sidebar-workspaces-toggle' in (n?.props ?? {}))
  const browserIndex = aside.children.findIndex(n => hasClass(n, 'dsh-td-sidebar-browser'))
  const footIndex = aside.children.findIndex(n => hasClass(n, 'dsh-td-sidebar-foot'))
  assert.equal(brandIndex, 0, 'brand bar must be first in collapsed rail')
  assert.equal(wsToggleIndex, brandIndex + 1, 'workspace management folder icon must sit directly below .dsh-td-sidebar-brand')
  assert.ok(browserIndex > wsToggleIndex && footIndex > browserIndex, 'browser and footer must follow top rail controls')

  assert.equal(findOne(aside, n => hasClass(n, 'dsh-td-sidebar-home')), null)
  assert.equal(findOne(aside, n => 'data-td-sidebar-return' in n.props), null)
  assert.equal(findOne(aside, n => 'data-td-workspaces-rail' in n.props), null)

  const visibleButtons = findAll(aside, n => n.tag === 'button' && !isHiddenInTree(n))
  assert.equal(visibleButtons.length, 4, 'collapsed rail must render exactly brand mark, expand toggle, workspace folder icon, and bottom tools icon')
  assert.ok('data-td-sidebar-brand-home' in visibleButtons[0].props)
  assert.ok('data-td-sidebar-toggle' in visibleButtons[1].props)
  assert.ok('data-td-sidebar-workspaces-toggle' in visibleButtons[2].props)
  assert.equal(visibleButtons[3].props['aria-label'], '工具与管理')

  // Inline management starts closed while collapsed
  assert.equal(findOne(s.tree(), n => 'data-td-workspace-management' in n.props), null)

  // Clicking collapsed brand mark returns to canvas WITHOUT expanding sidebar or opening management
  findOne(s.tree(), n => 'data-td-sidebar-brand-home' in n.props).props.onClick()
  await s.flush()
  assert.equal(s.activePanel, 'native-workbench')
  assert.equal(s.collapsed, true)
  assert.equal(findOne(s.tree(), n => 'data-td-workspace-management' in n.props), null)

  // Clicking collapsed folder icon expands sidebar AND opens inline workspace management
  s.calls.length = 0
  findOne(s.tree(), n => 'data-td-sidebar-workspaces-toggle' in n.props).props.onClick()
  await s.flush()
  assert.equal(s.collapsed, false)
  assert.deepEqual(s.calls.filter(c => c.kind === 'toggleSidebar'), [{ kind: 'toggleSidebar' }])
  assert.ok(findOne(s.tree(), n => 'data-td-workspace-management' in n.props))

  // Manual close and re-open stay synchronized
  findOne(s.tree(), n => 'data-td-workspace-manage-toggle' in n.props).props.onClick()
  await s.flush()
  assert.equal(findOne(s.tree(), n => 'data-td-workspace-management' in n.props), null)

  findOne(s.tree(), n => 'data-td-workspace-manage-toggle' in n.props).props.onClick()
  await s.flush()
  assert.ok(findOne(s.tree(), n => 'data-td-workspace-management' in n.props))
})

test('standalone WorkbenchWorkspaces without controlled props starts closed and toggles independently', async t => {
  const s = await mountSidebar(t, {
    mount: 'workspaces',
    locale: 'zh',
    workspaces: [
      { workspaceId: 'ws-solo', title: '独立挂载工作区', sessionIds: [] },
    ],
    defaultWorkspaceId: 'ws-solo',
  })

  assert.equal(findOne(s.tree(), n => 'data-td-workspace-management' in n.props), null)
  findOne(s.tree(), n => 'data-td-workspace-manage-toggle' in n.props).props.onClick()
  await s.flush()
  assert.ok(findOne(s.tree(), n => 'data-td-workspace-management' in n.props))
  findOne(s.tree(), n => 'data-td-workspace-manage-toggle' in n.props).props.onClick()
  await s.flush()
  assert.equal(findOne(s.tree(), n => 'data-td-workspace-management' in n.props), null)

  // Controlled mode: toggle notifies parent without triggering a redundant internal state rerender
  const observed = []
  const controlled = await mountSidebar(t, {
    mount: 'workspaces',
    locale: 'zh',
    workspaces: [{ workspaceId: 'ws-ctrl', title: '受控工作区', sessionIds: [] }],
    defaultWorkspaceId: 'ws-ctrl',
    workspacesProps: {
      workspaceManagementOpen: false,
      onWorkspaceManagementOpenChange: (next) => observed.push(next),
    },
  })
  const treeBefore = controlled.tree()
  assert.equal(findOne(treeBefore, n => 'data-td-workspace-management' in n.props), null)
  findOne(treeBefore, n => 'data-td-workspace-manage-toggle' in n.props).props.onClick()
  await controlled.flush()
  assert.deepEqual(observed, [true], 'controlled toggle must notify onWorkspaceManagementOpenChange')
  assert.equal(controlled.tree(), treeBefore,
    'controlled toggle must not trigger a redundant internal wsManageOpen state rerender')
})

test('sidebar stylesheet aligns light and dark tokens with Phytory Botanical Workbench with zero residual purple or hardcoded light-only component hexes', async t => {
  const s = await mountSidebar(t, { activePanel: 'native-workbench', collapsed: false })
  const css = s.styles.get('dsh-thoughtdag/workspaces.css')?.textContent ?? ''

  // 1. No residual upstream purple-tinted or legacy non-Botanical hex values anywhere in sidebar CSS
  assert.equal(
    /#6b5ce7|#eeebf2|#efedf5|#66616d|#6f6878|#8b8494|#f1eee8|#e5e1da|#b42318/i.test(css),
    false,
    'sidebar CSS must contain zero residual purple-tinted or legacy upstream hex values',
  )

  // 2. Single consolidated light/dark token blocks shared across .dsh-td-sidebar and standalone .dsh-td-ws,
  // with sidebar layout rules scoped strictly to .dsh-td-sidebar
  const lightTokenBlocks = [...css.matchAll(/(?:^|\n)\.dsh-td-sidebar\s*,\s*\.dsh-td-ws\{([^}]*)\}/g)]
  assert.equal(lightTokenBlocks.length, 1,
    'sidebar CSS must declare a single light --td-* token block scoped to .dsh-td-sidebar, .dsh-td-ws')
  const lightBlock = lightTokenBlocks[0][1]
  assert.equal(/padding:|border-right:|display:flex/.test(lightBlock), false,
    'shared .dsh-td-sidebar, .dsh-td-ws token block must not leak sidebar-only layout rules onto standalone .dsh-td-ws')

  const darkTokenBlocks = [...css.matchAll(/\[data-ds-dark-theme\]\s*\.dsh-td-sidebar\s*,\s*\[data-ds-dark-theme\]\s*\.dsh-td-ws\{([^}]*)\}/g)]
  assert.equal(darkTokenBlocks.length, 1,
    'sidebar CSS must declare a single dark --td-* token block scoped to [data-ds-dark-theme] .dsh-td-sidebar, [data-ds-dark-theme] .dsh-td-ws')
  const darkBlock = darkTokenBlocks[0][1]

  const sidebarLayoutBlocks = [...css.matchAll(/(?:^|\n)\.dsh-td-sidebar\{([^}]*)\}/g)]
  assert.equal(sidebarLayoutBlocks.length, 1, 'sidebar CSS must keep a single .dsh-td-sidebar layout rule')
  assert.ok(sidebarLayoutBlocks[0][1].includes('display:flex') && sidebarLayoutBlocks[0][1].includes('padding:0 12px') && sidebarLayoutBlocks[0][1].includes('border-right:'),
    'sidebar layout properties must remain scoped strictly to .dsh-td-sidebar')
  assert.equal(/(?:^|;)\s*--td-[a-z0-9-]+\s*:/i.test(sidebarLayoutBlocks[0][1]), false,
    '.dsh-td-sidebar layout block must not duplicate --td-* token declarations')

  // 3. Light tokens match .stitch/DESIGN.md Phytory Botanical Workbench palette
  const expectedLightTokens = {
    '--td-surface': '#faf9f6',
    '--td-card': '#ffffff',
    '--td-hover': '#f2f1ec',
    '--td-line': '#e4e2da',
    '--td-border-strong': '#cbc8bc',
    '--td-ink': '#18181b',
    '--td-muted': '#52525b',
    '--td-faint': '#71717a',
    '--td-accent': '#1f5e4b',
    '--td-accent-hover': '#17493a',
    '--td-on-accent': '#ffffff',
    '--td-selection': '#eef5f2',
    '--td-badge-bg': '#eef5f2',
    '--td-badge-ink': '#17493a',
    '--td-badge-border': '#c6ddd4',
    '--td-return-border': '#c6ddd4',
    '--td-return-ink': '#17493a',
    '--td-danger': '#a62626',
  }
  const parseVars = (block) => {
    const map = new Map()
    for (const m of block.matchAll(/(--td-[a-z0-9-]+)\s*:\s*([^;]+)/gi)) {
      map.set(m[1], m[2].trim().toLowerCase())
    }
    return map
  }
  const lightVars = parseVars(lightBlock)
  const darkVars = parseVars(darkBlock)

  for (const [token, expectedHex] of Object.entries(expectedLightTokens)) {
    assert.equal(lightVars.get(token), expectedHex, `light theme ${token} must match .stitch/DESIGN.md (${expectedHex})`)
  }

  // 4. Full dark-theme parity for every --td-* custom property declared on .dsh-td-sidebar, .dsh-td-ws
  const missingDarkTokens = [...lightVars.keys()].filter(name => !darkVars.has(name))
  assert.deepEqual(missingDarkTokens, [], 'every light --td-* token must have a dark-theme counterpart under [data-ds-dark-theme] .dsh-td-sidebar, [data-ds-dark-theme] .dsh-td-ws')

  for (const themeId of ['precision-dark', 'command-dark']) {
    const themeMatch = css.match(new RegExp(`\\[data-phytory-theme="${themeId}"\\]\\s*\\.dsh-td-sidebar\\s*,\\s*\\[data-phytory-theme="${themeId}"\\]\\s*\\.dsh-td-ws\\{([^}]*)\\}`))
    assert.ok(themeMatch, `sidebar stylesheet must declare Phytory theme tokens for ${themeId}`)
    const themeVars = parseVars(themeMatch[1])
    const missingThemeTokens = [...lightVars.keys()].filter(name => !themeVars.has(name))
    assert.deepEqual(missingThemeTokens, [], `every light --td-* token must have a ${themeId} counterpart`)
  }

  // 5. All component rules outside the theme token blocks route colors through --td-* variables (no hardcoded hex literals)
  const componentCss = css
    .replace(/(?:^|\n)\.dsh-td-sidebar\s*,\s*\.dsh-td-ws\{[^}]*\}/g, '')
    .replace(/\[data-ds-dark-theme\]\s*\.dsh-td-sidebar\s*,\s*\[data-ds-dark-theme\]\s*\.dsh-td-ws\{[^}]*\}/g, '')
    .replace(/(?:html|body)\[data-phytory-theme="[^"]+"\]\{[^}]*\}/g, '')
    .replace(/\[data-phytory-theme="[^"]+"\]\s*\.dsh-td-sidebar\s*,\s*\[data-phytory-theme="[^"]+"\]\s*\.dsh-td-ws\{[^}]*\}/g, '')
  const strayHexes = componentCss.match(/#[0-9a-f]{3,8}\b/gi) ?? []
  assert.deepEqual(strayHexes, [], 'sidebar component rules must route all colors through --td-* custom properties rather than hardcoded hex values')

  // 6. Key interactive controls reference the aligned theme variables
  assert.ok(/\.dsh-td-sidebar-icon:hover\{[^}]*background:var\(--td-hover\)/.test(componentCss))
  assert.ok(/\.dsh-td-sidebar-panel:hover,\.dsh-td-sidebar-panel\[aria-current=page\]\{[^}]*background:var\(--td-hover\)/.test(componentCss))
  assert.ok(/\.dsh-td-ws-search\{[^}]*background:var\(--td-card\)/.test(componentCss))
  assert.ok(/\.dsh-td-ws-row:hover\{[^}]*background:var\(--td-hover\)/.test(componentCss))
  assert.ok(/\.dsh-td-ws-dot\{[^}]*background:var\(--td-border-strong\)/.test(componentCss))

  // 7. .stitch/DESIGN.md §6 Motion rule: every transition strictly targets transform, opacity, background-color, border-color (or none for reduced motion)
  const allowedTransitionProps = new Set(['transform', 'opacity', 'background-color', 'border-color', 'none'])
  const splitTopLevelCommas = (value) => {
    const parts = []
    let depth = 0
    let start = 0
    for (let i = 0; i < value.length; i += 1) {
      const ch = value[i]
      if (ch === '(') depth += 1
      else if (ch === ')') depth = Math.max(0, depth - 1)
      else if (ch === ',' && depth === 0) {
        parts.push(value.slice(start, i))
        start = i + 1
      }
    }
    parts.push(value.slice(start))
    return parts
  }
  const transitionMatches = [...css.matchAll(/transition\s*:\s*([^;}]+)/gi)]
  assert.ok(transitionMatches.length > 0, 'sidebar CSS must include transition declarations to validate')
  const disallowedTransitions = []
  for (const [, rawValue] of transitionMatches) {
    for (const clause of splitTopLevelCommas(rawValue)) {
      const prop = clause.trim().split(/\s+/)[0]?.replace(/!important$/i, '').toLowerCase()
      if (prop && !allowedTransitionProps.has(prop)) disallowedTransitions.push(prop)
    }
  }
  assert.deepEqual(disallowedTransitions, [],
    '.stitch/DESIGN.md §6 requires all transitions to stay strictly within transform, opacity, background-color, border-color (or none)')
})

test('listPresets localizes built-in presets to Chinese while preserving custom preset names and descriptions', async t => {
  const cleanups = []
  const remotePresets = {
    async list() {
      return {
        ok: true,
        value: {
          presets: [
            { id: 'standard', name: 'standard', description: '', isDefault: true },
            { id: 'ptc', name: '', description: '' },
            { id: 'minimal', name: 'minimal' },
            { id: 'cordis', name: 'cordis' },
            { id: 'scientific', name: '科研证据模式', description: '带证据校验的科研模式' },
            { id: 'broken-one', name: '坏掉的', broken: true },
          ],
        },
      }
    },
  }
  const ctx = {
    sessions: { list: { getSnapshot: () => ({ byId: {} }) }, create: () => 's1', retain: () => ({ ready: Promise.resolve({}), release() {} }) },
    uiSession: { sessionStatus: { getSnapshot: () => new Map(), subscribe: () => () => {} } },
    slots: { inject() {}, register: () => () => {} },
    layout: {},
    locale: { register: () => () => {}, bind: () => key => key },
    remote: { agentPresets: remotePresets },
    inject(deps, fn) {
      if (Array.isArray(deps) && deps.includes('remote.agentPresets')) {
        fn({ remote: { agentPresets: remotePresets } })
      }
    },
    effect(fn) { cleanups.push(fn()) },
  }
  let plugin
  const window = { __ModuleLoader__: { load(spec) { plugin = spec.factory(() => ({ createElement() {} })) } }, setTimeout() {} }
  new Script(source, { filename: 'workbench/dsh/client.js', importModuleDynamically: () => new Promise(() => {}) }).runInNewContext({
    window,
    console: { warn() {}, info() {}, error() {} },
    performance: { now: () => 0 },
    localStorage: { getItem: () => null },
    location: { search: '?tdPanel=off' },
    URLSearchParams,
    URL,
    document: { head: { querySelector: () => ({ textContent: '' }), querySelectorAll: () => [] } },
  })
  plugin.apply(ctx)
  t.after(() => { for (const cleanup of cleanups.reverse()) cleanup?.() })

  const presets = JSON.parse(JSON.stringify(await window.__dshThoughtDagHost.canvasExecution.listPresets()))
  assert.deepEqual(presets.map(p => [p.id, p.name]), [
    ['standard', '标准模式'],
    ['ptc', 'PTC 模式'],
    ['minimal', '极简模式'],
    ['cordis', '创造模式'],
    ['scientific', '科研证据模式'],
  ])
  assert.match(presets[0].description, /处理代码、文件和资料/)
  assert.match(presets[1].description, /批量调用工具/)
  assert.match(presets[2].description, /上下文压缩/)
  assert.match(presets[3].description, /用对话定制 DSH/)
  assert.equal(presets[4].description, '带证据校验的科研模式')
})

test('getModelCatalog forwards reasoning metadata and submit passes reasoningEffort for explicit and host-default models', async t => {
  const cleanups = []
  const selectCalls = []
  const sessionId = 'session-effort-1'
  let preset = 'standard'
  const session = {
    projections: { faceOf: () => ({ getSnapshot: () => preset }) },
    getSnapshot: () => ({ openState: 'ready', running: false, removed: false }),
    subscribe: () => () => {},
    beginSubmission() {
      return { requestId: 'req-effort-1', abandon() {} }
    },
    async prompt() {
      return { ok: true }
    },
  }
  const remoteSession = {
    async modelCatalog() {
      return {
        ok: true,
        value: {
          groups: [
            {
              id: 'deepseek',
              name: 'DeepSeek',
              models: [
                {
                  id: 'deepseek-reasoner',
                  name: 'DeepSeek R1',
                  description: 'Reasoning model',
                  reasoning: {
                    efforts: [
                      { id: 'low', name: 'Low' },
                      { id: 'high', name: 'High', description: 'Deep think' },
                    ],
                    defaultEffort: 'high',
                  },
                },
              ],
            },
            {
              id: 'openai',
              name: 'OpenAI',
              models: [
                {
                  id: 'gpt-4o',
                  name: 'GPT-4o',
                  description: 'Fast chat model',
                },
              ],
            },
          ],
          default: {
            provider: 'deepseek',
            model: 'deepseek-reasoner',
            reasoningEffort: 'high',
          },
        },
      }
    },
    async selectModel(payload) {
      selectCalls.push(structuredClone(payload))
      return { ok: true }
    },
  }
  const ctx = {
    sessions: {
      list: { getSnapshot: () => ({ byId: { [sessionId]: { id: sessionId } } }) },
      create: () => sessionId,
      retain: () => ({ ready: Promise.resolve({ session, eventSource: { getSnapshot: () => ({ entries: [] }), subscribe: () => () => {} } }), release() {} }),
    },
    uiSession: { sessionStatus: { getSnapshot: () => new Map(), subscribe: () => () => {} } },
    slots: { inject() {}, register: () => () => {} },
    layout: {},
    locale: { register: () => () => {}, bind: () => key => key },
    remote: { session: remoteSession },
    effect(fn) { cleanups.push(fn()) },
  }
  let plugin
  const window = { __ModuleLoader__: { load(spec) { plugin = spec.factory(() => ({ createElement() {} })) } }, setTimeout() {} }
  new Script(source, { filename: 'workbench/dsh/client.js', importModuleDynamically: () => new Promise(() => {}) }).runInNewContext({
    window,
    console: { warn() {}, info() {}, error() {} },
    performance: { now: () => 0 },
    localStorage: { getItem: () => null },
    location: { search: '?tdPanel=off' },
    URLSearchParams,
    URL,
    document: { head: { querySelector: () => ({ textContent: '' }), querySelectorAll: () => [] } },
  })
  plugin.apply(ctx)
  t.after(() => { for (const cleanup of cleanups.reverse()) cleanup?.() })

  const api = window.__dshThoughtDagHost.canvasExecution
  const catalog = JSON.parse(JSON.stringify(await api.getModelCatalog()))
  assert.deepEqual(catalog.default, {
    provider: 'deepseek',
    model: 'deepseek-reasoner',
    reasoningEffort: 'high',
  })
  assert.deepEqual(catalog.defaultSelection, catalog.default)
  assert.equal(catalog.models.length, 2)
  assert.deepEqual(catalog.models[0], {
    id: 'deepseek::deepseek-reasoner',
    name: 'DeepSeek R1 · DeepSeek',
    provider: 'deepseek',
    providerName: 'DeepSeek',
    description: 'Reasoning model',
    reasoning: {
      efforts: [
        { id: 'low', name: 'Low' },
        { id: 'high', name: 'High', description: 'Deep think' },
      ],
      defaultEffort: 'high',
    },
    efforts: ['low', 'high'],
  })
  assert.equal(catalog.models[1].reasoning, undefined)
  assert.equal(catalog.models[1].efforts, undefined)

  // Backward-compatible listModels returns the same models array.
  const listOnly = JSON.parse(JSON.stringify(await api.listModels()))
  assert.deepEqual(listOnly, catalog.models)

  const observer = await api.observe(sessionId, () => {})

  // 1. Explicit provider::model + reasoningEffort
  await observer.submit('q1', async () => {}, undefined, [], {
    model: 'deepseek::deepseek-reasoner',
    reasoningEffort: 'low',
    skipPresetCheck: true,
  })
  assert.deepEqual(selectCalls.at(-1), {
    sessionId,
    provider: 'deepseek',
    model: 'deepseek-reasoner',
    reasoningEffort: 'low',
  })

  // 2. Explicit harness/agent/provider/model + reasoningEffort
  await observer.submit('q2', async () => {}, undefined, [], {
    model: 'harness/agent/openai/gpt-4o',
    reasoningEffort: 'medium',
    skipPresetCheck: true,
  })
  assert.deepEqual(selectCalls.at(-1), {
    sessionId,
    provider: 'openai',
    model: 'gpt-4o',
    reasoningEffort: 'medium',
  })

  // 3. Host-default model ('harness/agent') + explicit reasoningEffort resolves default from modelCatalog
  await observer.submit('q3', async () => {}, undefined, [], {
    model: 'harness/agent',
    reasoningEffort: 'low',
    skipPresetCheck: true,
  })
  assert.deepEqual(selectCalls.at(-1), {
    sessionId,
    provider: 'deepseek',
    model: 'deepseek-reasoner',
    reasoningEffort: 'low',
  })

  // 4. Omitted model + explicit reasoningEffort also resolves default from modelCatalog
  await observer.submit('q4', async () => {}, undefined, [], {
    reasoningEffort: 'high',
    skipPresetCheck: true,
  })
  assert.deepEqual(selectCalls.at(-1), {
    sessionId,
    provider: 'deepseek',
    model: 'deepseek-reasoner',
    reasoningEffort: 'high',
  })

  // 5. Host-default model without reasoningEffort does not call selectModel
  const countBefore = selectCalls.length
  await observer.submit('q5', async () => {}, undefined, [], {
    model: 'harness/agent',
    skipPresetCheck: true,
  })
  assert.equal(selectCalls.length, countBefore)

  observer.release()
})

test('ADR-0014 Model Connection: Layout A launcher, Magpie discovery/fallback/tuning preservation, disconnect, Desktop loopback OAuth, and onboarding', async t => {
  const flush = async (rounds = 4) => {
    for (let i = 0; i < rounds; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
  }
  const collect = (node, pred, out = []) => {
    if (!node || typeof node !== 'object') return out
    if (Array.isArray(node)) {
      for (const child of node) collect(child, pred, out)
      return out
    }
    if (pred(node)) out.push(node)
    if (node.children) collect(node.children, pred, out)
    if (node.props?.children) collect(node.props.children, pred, out)
    return out
  }
  const textOf = (node) => {
    if (node === null || node === undefined || typeof node === 'boolean') return ''
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map(textOf).join('')
    if (typeof node === 'object') return textOf(node.children) + textOf(node.props?.children)
    return ''
  }

  function setupModelConnectionHarness(options = {}) {
    const { React, mount } = createTestReact()
    const cleanups = []
    const registeredSlots = []
    const localStorageWrites = []
    const windowOpenCalls = []
    const mutatedSettings = []
    const credentialSets = []
    const credentialUnsets = []
    const discoverRequests = []
    const accountCalls = []
    let defaultInitCalls = 0
    let settingsRevision = 1
    let defaultRevision = 1
    const providers = structuredClone(options.initialProviders ?? {})
    const creds = new Map(Object.entries(options.initialCredentials ?? {}))
    let discoverImpl = options.discoverImpl ?? (async (_ns, _req) => ({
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
        for (const ref of refs) {
          out[ref] = { configured: creds.has(ref), writable: true }
        }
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
      async getState() {
        return { ok: true, value: structuredClone(accountView) }
      },
      async getProfile() {
        return { ok: true, value: { status: 'ready', value: { id: 'u1', name: 'Dr. Lin', contact: '138****0000' } } }
      },
      async startSignIn(clientMeta, callbackOrigin, loginSource) {
        accountCalls.push({ op: 'startSignIn', clientMeta, callbackOrigin, loginSource })
        accountView = {
          ...accountView,
          attempt: {
            id: 'att-1',
            phase: 'waiting-browser',
            authorizeUrl: 'https://platform.deepseek.com/dsh/authorize?state=abc',
          },
        }
        return { ok: true, value: structuredClone(accountView) }
      },
      async cancelSignIn(id) {
        accountCalls.push({ op: 'cancelSignIn', id })
        accountView = { ...accountView, attempt: { id, phase: 'cancelled' } }
        return { ok: true, value: structuredClone(accountView) }
      },
      async hasRunningAccountTasks() {
        return { ok: true, value: false }
      },
      async signOut() {
        accountCalls.push({ op: 'signOut' })
        accountView = { ...accountView, status: 'signed-out', attempt: null }
        return { ok: true, value: structuredClone(accountView) }
      },
    }
    const remoteSession = {
      async modelCatalog() {
        return { ok: true, value: { groups: structuredClone(catalogGroups), default: null } }
      },
      async initializeDefaultModel() {
        defaultInitCalls += 1
        return { ok: true }
      },
    }

    const ctx = {
      sessions: { list: { getSnapshot: () => ({ byId: {} }) } },
      uiSession: { sessionStatus: { getSnapshot: () => new Map(), subscribe: () => () => {} } },
      slots: {
        inject(name, factory) {
          if (name === 'settings.launcher' || name === 'settings.onboarding') {
            cleanups.push(factory())
          }
        },
        register(opts, component) {
          registeredSlots.push({ options: opts, component })
          return () => {}
        },
      },
      layout: {},
      locale: {
        getSnapshot: () => ({ active: 'zh-CN' }),
        register: () => () => {},
        bind: () => key => key,
      },
      theme: { getTheme: () => ({ active: { colorScheme: 'light' } }) },
      remote: {
        session: remoteSession,
        settings: remoteSettings,
        credentials: remoteCredentials,
        llm: remoteLlm,
        account: remoteAccount,
        $on: () => () => {},
      },
      effect(fn) { cleanups.push(fn()) },
    }

    let plugin
    const sandboxWindow = {
      __ModuleLoader__: { load(spec) { plugin = spec.factory(() => React) } },
      setTimeout() {},
      open(url, target, features) {
        windowOpenCalls.push({ url, target, features })
        return null
      },
      dispatchEvent() {},
    }
    const sandboxGlobals = {
      window: sandboxWindow,
      phytoryDesktop: options.desktop ? {} : undefined,
      __DSH_TRANSPORT__: options.streamBaseUrl ? { streamBaseUrl: options.streamBaseUrl } : undefined,
      console: { warn() {}, info() {}, error() {} },
      performance: { now: () => 0 },
      localStorage: {
        getItem: () => null,
        setItem: (k, v) => { localStorageWrites.push({ k, v }) },
      },
      location: options.location ?? { protocol: 'http:', origin: 'http://127.0.0.1:3080', search: '?tdPanel=off' },
      URLSearchParams,
      URL,
      CustomEvent: class CustomEvent { constructor(type, init) { this.type = type; this.detail = init?.detail } },
      document: {
        head: { querySelector: () => ({ textContent: '' }), querySelectorAll: () => [], append() {} },
        createElement: () => ({ setAttribute() {}, textContent: '' }),
        addEventListener() {},
        removeEventListener() {},
      },
      async fetch() { return { ok: true, status: 200, async json() { return { extensions: [] } } } },
    }
    sandboxGlobals.globalThis = sandboxGlobals
    new Script(source, { filename: 'workbench/dsh/client.js', importModuleDynamically: () => new Promise(() => {}) })
      .runInNewContext(sandboxGlobals)
    plugin.apply(ctx)
    t.after(() => { for (const cleanup of cleanups.reverse()) cleanup?.() })

    return {
      React, mount, registeredSlots, sandboxWindow,
      providers, creds, localStorageWrites, windowOpenCalls,
      mutatedSettings, credentialSets, credentialUnsets, discoverRequests, accountCalls,
      getDefaultInitCalls: () => defaultInitCalls,
      setDiscoverImpl(fn) { discoverImpl = fn },
    }
  }

  // Scenario 1: Fresh unconfigured Desktop instance -> Magpie connect + auto-default + write-only key + Desktop loopback OAuth
  const h1 = setupModelConnectionHarness({
    desktop: true,
    streamBaseUrl: 'http://127.0.0.1:45678',
    location: { protocol: 'phytory-app:', origin: 'phytory-app://app', search: '?tdPanel=off' },
  })
  const launcherSlot = h1.registeredSlots.find(s => s.options?.name === 'settings.launcher')
  const onboardingSlot = h1.registeredSlots.find(s => s.options?.name === 'settings.onboarding' && s.options?.id === 'deepseek-official')
  assert.ok(launcherSlot && launcherSlot.options.priority === -100, 'must shadow settings.launcher at priority -100')
  assert.ok(onboardingSlot && onboardingSlot.options.priority === -100, 'must shadow settings.onboarding deepseek-official at priority -100')

  const openSettingsCalls = []
  const view = h1.mount(() => h1.React.createElement(launcherSlot.component, {
    wide: true,
    openSettings: () => openSettingsCalls.push(true),
    t: k => k,
  }))
  await flush()

  // Unconfigured bottom-left trigger opens modal directly on Magpie tab
  const unconfiguredBtn = collect(view.tree(), n => n.props?.['data-phytory-mc-trigger'] === 'unconfigured')[0]
  assert.ok(unconfiguredBtn, 'unconfigured state must render direct connect trigger')
  unconfiguredBtn.props.onClick()
  await flush()

  const dialog = collect(view.tree(), n => 'data-phytory-model-connection-dialog' in (n.props ?? {}))[0]
  assert.ok(dialog, 'clicking bottom-left trigger must open Layout A dialog directly')
  assert.equal(dialog.props['data-phytory-mc-tab'], 'magpie')

  // Fill Magpie URL + API key and submit
  const urlInput = collect(view.tree(), n => 'data-phytory-mc-url' in (n.props ?? {}))[0]
  const keyInput = collect(view.tree(), n => 'data-phytory-mc-key' in (n.props ?? {}))[0]
  urlInput.props.onChange({ target: { value: 'http://127.0.0.1:3425/v1' } })
  keyInput.props.onChange({ target: { value: 'sk-magpie-live-test' } })
  await flush()

  const form = collect(view.tree(), n => n.tag === 'form')[0]
  await form.props.onSubmit({ preventDefault() {} })
  await flush(12)

  assert.equal(h1.discoverRequests.length, 1)
  assert.equal(h1.discoverRequests[0].ns, 'llm-pi-ai')
  assert.equal(h1.discoverRequests[0].req.baseURL, 'http://127.0.0.1:3425/v1')
  assert.equal(h1.discoverRequests[0].req.api, 'openai-completions')
  assert.equal(h1.credentialSets.length, 1)
  assert.deepEqual(h1.credentialSets[0], { ref: 'MAGPIE_API_KEY', value: 'sk-magpie-live-test' })
  assert.equal(h1.localStorageWrites.length, 0, 'API key must never touch localStorage')
  assert.equal(h1.providers.magpie.apiKeyEnv, 'MAGPIE_API_KEY')
  assert.equal(h1.providers.magpie.models.length, 2)

  // First connect with zero previous models auto-sets agent-default-model
  const defaultMutation = h1.mutatedSettings.find(m => m.ns === 'agent-default-model')
  assert.ok(defaultMutation, 'first Magpie connect must set agent-default-model when host had zero models')
  assert.deepEqual(defaultMutation.ops[0], { op: 'set', path: ['provider'], value: 'magpie' })
  assert.deepEqual(defaultMutation.ops[1], { op: 'set', path: ['model'], value: 'group/never-stuck' })

  // Bottom-left now shows connected status & menu without upstream contactUs
  const connectedBtn = collect(view.tree(), n => n.props?.['data-phytory-mc-trigger'] === 'connected')[0]
  assert.ok(connectedBtn, 'connected state must show connected status trigger')
  connectedBtn.props.onClick()
  await flush()
  const menu = collect(view.tree(), n => 'data-phytory-mc-menu' in (n.props ?? {}))[0]
  assert.ok(menu, 'connected click opens compact upward menu')
  assert.equal(/contactUs|联系我们/i.test(textOf(menu)), false, 'must remove upstream contactUs entry')

  // Open DeepSeek tab from connected menu and verify Desktop loopback callbackOrigin
  const dsMenuItem = collect(view.tree(), n => 'data-phytory-mc-menu-deepseek' in (n.props ?? {}))[0]
  dsMenuItem.props.onClick()
  await flush()
  const dsStartBtn = collect(view.tree(), n => 'data-phytory-mc-ds-start' in (n.props ?? {}))[0]
  assert.ok(dsStartBtn, 'DeepSeek tab must expose browser sign-in button')
  dsStartBtn.props.onClick()
  await flush(10)

  assert.equal(h1.accountCalls[0].op, 'startSignIn')
  assert.equal(h1.accountCalls[0].callbackOrigin, 'http://127.0.0.1:45678', 'Desktop OAuth must use loopback streamBaseUrl origin, not phytory-app://app')
  assert.equal(h1.accountCalls[0].loginSource, 'web')
  assert.equal(h1.windowOpenCalls.length, 1)
  assert.ok(h1.windowOpenCalls[0].url.startsWith('https://platform.deepseek.com/dsh/authorize'))
  assert.ok(h1.windowOpenCalls[0].url.includes('theme=light'))

  // Closing while waiting cancels the pending host attempt
  const closeBtn = collect(view.tree(), n => 'data-phytory-mc-close' in (n.props ?? {}))[0]
  closeBtn.props.onClick()
  await flush()
  assert.equal(h1.accountCalls.at(-1).op, 'cancelSignIn')
  assert.equal(h1.accountCalls.at(-1).id, 'att-1')

  // Scenario 2: Discovery failure auto-expands Advanced options + manual model ID fallback saves cleanly
  const h2 = setupModelConnectionHarness({
    discoverImpl: async () => ({ ok: false, error: { message: '401 Unauthorized' } }),
  })
  const launcher2 = h2.registeredSlots.find(s => s.options?.name === 'settings.launcher')
  const view2 = h2.mount(() => h2.React.createElement(launcher2.component, { wide: true, t: k => k }))
  await flush()
  h2.sandboxWindow.__dshThoughtDagHost.openModelConnection({ tab: 'magpie' })
  await flush()
  collect(view2.tree(), n => 'data-phytory-mc-url' in (n.props ?? {}))[0].props.onChange({ target: { value: 'https://relay.example.com/v1' } })
  collect(view2.tree(), n => 'data-phytory-mc-key' in (n.props ?? {}))[0].props.onChange({ target: { value: 'sk-manual-key' } })
  await flush()
  await collect(view2.tree(), n => n.tag === 'form')[0].props.onSubmit({ preventDefault() {} })
  await flush(10)

  assert.ok(collect(view2.tree(), n => 'data-phytory-mc-error' in (n.props ?? {}))[0], 'discovery failure must show inline error')
  assert.ok(collect(view2.tree(), n => 'data-phytory-mc-adv-body' in (n.props ?? {}))[0], 'discovery failure must auto-expand Advanced options')
  collect(view2.tree(), n => 'data-phytory-mc-manual-models' in (n.props ?? {}))[0].props.onChange({ target: { value: 'custom/model-a, custom/model-b' } })
  await flush()
  await collect(view2.tree(), n => n.tag === 'form')[0].props.onSubmit({ preventDefault() {} })
  await flush(10)
  assert.deepEqual(h2.providers.magpie.models.map(m => m.id), ['custom/model-a', 'custom/model-b'])

  // Scenario 3: Updating existing Web-style Magpie preserves MAGPIE_GATEWAY_KEY, per-model reasoningEfforts, and sibling shared key on disconnect
  const h3 = setupModelConnectionHarness({
    initialProviders: {
      magpie: {
        displayName: 'Magpie',
        apiKeyEnv: 'MAGPIE_GATEWAY_KEY',
        api: 'openai-completions',
        baseURL: 'http://127.0.0.1:3425/v1',
        streamIdleTimeoutMs: 600000,
        models: [
          { id: 'group/never-stuck', name: '永不卡住', reasoningEfforts: { high: 'high', xhigh: 'xhigh' } },
        ],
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
  const launcher3 = h3.registeredSlots.find(s => s.options?.name === 'settings.launcher')
  const onboarding3 = h3.registeredSlots.find(s => s.options?.name === 'settings.onboarding' && s.options?.id === 'deepseek-official')
  let onboardingCompleted = 0
  const obView3 = h3.mount(() => h3.React.createElement(onboarding3.component, {
    explicit: false,
    complete: () => { onboardingCompleted += 1 },
    t: k => k,
  }))
  await flush(8)
  assert.equal(onboardingCompleted, 1, 'onboarding must auto-complete silently when models are already configured')
  assert.equal(obView3.tree(), null)

  const view3 = h3.mount(() => h3.React.createElement(launcher3.component, { wide: true, t: k => k }))
  await flush()
  h3.sandboxWindow.__dshThoughtDagHost.openModelConnection({ tab: 'magpie' })
  await flush()
  // Leave key blank -> reuses stored MAGPIE_GATEWAY_KEY and preserves per-model reasoningEfforts
  await collect(view3.tree(), n => n.tag === 'form')[0].props.onSubmit({ preventDefault() {} })
  await flush(10)
  assert.equal(h3.credentialSets.length, 0, 'blank key on edit must not overwrite stored credential')
  assert.equal(h3.providers.magpie.apiKeyEnv, 'MAGPIE_GATEWAY_KEY')
  assert.equal(h3.providers.magpie.streamIdleTimeoutMs, 600000)
  assert.deepEqual(h3.providers.magpie.models[0].reasoningEfforts, { high: 'high', xhigh: 'xhigh' })
  assert.equal(h3.providers.magpie.models[1].id, 'auto/glm-5.3')

  // Disconnect Magpie -> removes providers.magpie but keeps MAGPIE_GATEWAY_KEY shared by magpie-responses
  h3.sandboxWindow.__dshThoughtDagHost.openModelConnection({ tab: 'magpie' })
  await flush()
  collect(view3.tree(), n => 'data-phytory-mc-disconnect' in (n.props ?? {}))[0].props.onClick()
  await flush()
  await collect(view3.tree(), n => 'data-phytory-mc-disconnect-proceed' in (n.props ?? {}))[0].props.onClick()
  await flush(10)
  assert.equal(h3.providers.magpie, undefined)
  assert.equal(h3.credentialUnsets.length, 0, 'must not unset MAGPIE_GATEWAY_KEY while sibling magpie-responses still uses it')
})

test('openWorkspacePreservingPanel keeps native-workbench active even when host uiWorkspace.openWorkspace reveals conversation', async (t) => {
  let activePanelId = 'native-workbench'
  const selectedPanels = []
  let openWorkspaceCalls = 0
  const cleanups = []
  const ctx = {
    slots: {
      inject: () => {},
      register: () => () => {},
      entriesOfSlot: () => [],
      subscribe: () => () => {},
    },
    locale: {
      register: () => () => {},
      bind: () => k => k,
      subscribe: () => () => {},
    },
    layout: {
      panelInfo: { getSnapshot: () => ({ activePanelId }) },
      selectPanel: (id) => {
        selectedPanels.push(id)
        activePanelId = id
      },
      toggleSidebar: () => {},
    },
    sessions: { list: { getSnapshot: () => ({ byId: {} }) } },
    uiSession: { sessionStatus: { getSnapshot: () => new Map(), subscribe: () => () => {} } },
    workspaces: { list: { getSnapshot: () => ({ phase: 'ready', state: 'ready', items: [] }), subscribe: () => () => {} } },
    uiWorkspace: {
      openWorkspace: async () => {
        openWorkspaceCalls += 1
        // Simulate dsh ui-workspace calling replaceMain(..., 'reveal') -> selectPanel(null)
        await Promise.resolve()
        activePanelId = null
        selectedPanels.push(null)
      },
    },
    remote: { session: {} },
    effect: (fn) => { cleanups.push(fn()) },
  }
  let plugin
  const sandboxWindow = { __ModuleLoader__: { load(spec) { plugin = spec.factory(() => ({ createElement() {} })) } }, setTimeout() {} }
  new Script(source, { filename: 'workbench/dsh/client.js', importModuleDynamically: () => new Promise(() => {}) }).runInNewContext({
    window: sandboxWindow, console: { warn() {}, info() {}, error() {} }, performance: { now: () => 0 },
    localStorage: { getItem: () => null }, location: { search: '?tdPanel=off' }, URLSearchParams, URL,
    document: { title: 'Phytory 禾络', head: { querySelector: () => ({ textContent: '' }), querySelectorAll: () => [] } },
    async fetch() { return { ok: true, status: 200, async json() { return { extensions: [] } } } },
  })
  plugin.apply(ctx)
  t.after(() => { for (const cleanup of cleanups.reverse()) cleanup?.() })

  await sandboxWindow.__dshThoughtDagHost.researchMaterials.openWorkspace('ws-perf')
  assert.equal(openWorkspaceCalls, 1)
  assert.equal(activePanelId, 'native-workbench', 'opening a workspace from inside workbench must keep native-workbench active')
  assert.equal(selectedPanels.at(-1), 'native-workbench')
})

test('canvasExecution.selectPreset switches blank session preset via remote.agentPresets.select and unlocks matching submit', async t => {
  const cleanups = []
  const selectCalls = []
  let projectedPreset = 'standard'
  let allowSwitch = true
  const sessionId = 'sess-blank-switch'
  const session = {
    projections: { faceOf: () => ({ getSnapshot: () => projectedPreset }) },
    getSnapshot: () => ({ openState: 'ready', running: false, removed: false }),
    subscribe: () => () => {},
    beginSubmission: () => ({ requestId: 'req-switch-1', abandon() {} }),
    prompt: async () => ({ ok: true }),
  }
  const remotePresets = {
    async select(sid, presetId) {
      selectCalls.push([sid, presetId])
      if (!allowSwitch) return { ok: false, error: { code: 'agent-preset/locked', message: 'This session has already started' } }
      return { ok: true, value: presetId }
    },
  }
  const ctx = {
    sessions: {
      list: { getSnapshot: () => ({ byId: { [sessionId]: { id: sessionId } } }) },
      create: () => sessionId,
      retain: () => ({ ready: Promise.resolve({ session }), release() {} }),
    },
    uiSession: { sessionStatus: { getSnapshot: () => new Map(), subscribe: () => () => {} } },
    slots: { inject() {}, register: () => () => {} },
    layout: {},
    locale: { register: () => () => {}, bind: () => k => k },
    remote: { agentPresets: remotePresets, session: {} },
    inject(deps, fn) {
      if (Array.isArray(deps) && deps.includes('remote.agentPresets')) {
        fn({ remote: { agentPresets: remotePresets } })
      }
    },
    effect(fn) { cleanups.push(fn()) },
  }
  let plugin
  const sandboxWindow = { __ModuleLoader__: { load(spec) { plugin = spec.factory(() => ({ createElement() {} })) } }, setTimeout() {} }
  new Script(source, { filename: 'workbench/dsh/client.js', importModuleDynamically: () => new Promise(() => {}) }).runInNewContext({
    window: sandboxWindow,
    console: { warn() {}, info() {}, error() {} },
    performance: { now: () => 0 },
    localStorage: { getItem: () => null },
    location: { search: '?tdPanel=off' },
    URLSearchParams,
    URL,
    document: { head: { querySelector: () => ({ textContent: '' }), querySelectorAll: () => [] } },
    async fetch() { return { ok: true, status: 200, async json() { return { extensions: [] } } } },
  })
  plugin.apply(ctx)
  t.after(() => { for (const cleanup of cleanups.reverse()) cleanup?.() })

  const hostExec = sandboxWindow.__dshThoughtDagHost.canvasExecution
  assert.equal(typeof hostExec.selectPreset, 'function', 'canvasExecution must expose selectPreset')

  const observer = await hostExec.observe(sessionId, () => {})
  t.after(() => observer.release())

  // Without calling selectPreset, submitting with a different preset still rejects
  await assert.rejects(
    () => observer.submit('hello', async () => {}, undefined, [], { agentPreset: 'neutral-lab-mode' }),
    /无法确认目标 Agent preset/,
  )

  // Calling selectPreset on blank session succeeds and lets submit proceed even before projection syncs
  const switched = JSON.parse(JSON.stringify(await hostExec.selectPreset(sessionId, 'neutral-lab-mode')))
  assert.deepEqual(switched, { ok: true, preset: 'neutral-lab-mode' })
  assert.deepEqual(selectCalls, [[sessionId, 'neutral-lab-mode']])

  const accepted = await observer.submit('hello', async () => {}, undefined, [], { agentPreset: 'neutral-lab-mode' })
  assert.equal(accepted.accepted, true)

  // If selectPreset is rejected (e.g. locked session), submit still fails closed
  allowSwitch = false
  const denied = await hostExec.selectPreset(sessionId, 'other-mode')
  assert.equal(denied.ok, false)
  await assert.rejects(
    () => observer.submit('hello again', async () => {}, undefined, [], { agentPreset: 'other-mode' }),
    /无法确认目标 Agent preset/,
  )
})

test('CanvasSidebar collapses on stagePresentation without stealing focus and restores exact prior collapsed state on exit or route switch', async t => {
  // Case 1: Expanded sidebar -> collapses on presentation enter (no focus steal) -> restores on exit
  const expanded = await mountSidebar(t, {
    activePanel: 'native-workbench',
    collapsed: false,
    initialMode: { route: 'session', workspaceId: 'ws-1', stagePresentation: false },
  })
  assert.equal(expanded.collapsed, false)
  assert.equal(expanded.focusLog.length, 0)

  expanded.setWorkbenchMode({ stagePresentation: true })
  await expanded.flush()
  assert.equal(expanded.collapsed, true, 'expanded sidebar must collapse when entering stage presentation')
  assert.equal(expanded.focusLog.length, 0, 'programmatic presentation collapse must not steal keyboard focus')
  assert.equal(
    findOne(expanded.tree(), n => 'data-td-sidebar' in n.props)?.props['data-td-sidebar-collapsed'],
    'true',
  )

  expanded.setWorkbenchMode({ stagePresentation: false })
  await expanded.flush()
  assert.equal(expanded.collapsed, false, 'sidebar must restore to expanded state on presentation exit')
  assert.equal(expanded.focusLog.length, 0, 'programmatic presentation restore must not steal keyboard focus')

  // Case 2: Expanded -> enter presentation -> route switch away from session restores expanded sidebar
  expanded.setWorkbenchMode({ route: 'session', stagePresentation: true })
  await expanded.flush()
  assert.equal(expanded.collapsed, true)
  expanded.setWorkbenchMode({ route: 'canvas', stagePresentation: false })
  await expanded.flush()
  assert.equal(expanded.collapsed, false, 'leaving session mode must restore prior expanded sidebar')

  // Case 3: User manually re-expands during presentation -> exiting presentation must NOT re-collapse
  expanded.setWorkbenchMode({ route: 'session', stagePresentation: true })
  await expanded.flush()
  assert.equal(expanded.collapsed, true)
  const toggleBtn = findOne(expanded.tree(), n => n.tag === 'button' && 'data-td-sidebar-toggle' in n.props)
  toggleBtn.props.onClick()
  await expanded.flush()
  assert.equal(expanded.collapsed, false)
  expanded.setWorkbenchMode({ stagePresentation: false })
  await expanded.flush()
  assert.equal(expanded.collapsed, false, 'manual expand during presentation must stay expanded on exit')

  // Case 4: Already-collapsed sidebar stays collapsed on enter and exit (zero toggleSidebar calls)
  const preCollapsed = await mountSidebar(t, {
    activePanel: 'native-workbench',
    collapsed: true,
    initialMode: { route: 'session', workspaceId: 'ws-1', stagePresentation: false },
  })
  const togglesBefore = preCollapsed.calls.filter(c => c.kind === 'toggleSidebar').length
  preCollapsed.setWorkbenchMode({ stagePresentation: true })
  await preCollapsed.flush()
  assert.equal(preCollapsed.collapsed, true)
  preCollapsed.setWorkbenchMode({ stagePresentation: false })
  await preCollapsed.flush()
  assert.equal(preCollapsed.collapsed, true, 'pre-collapsed sidebar must remain collapsed after presentation exit')
  assert.equal(
    preCollapsed.calls.filter(c => c.kind === 'toggleSidebar').length,
    togglesBefore,
    'pre-collapsed sidebar must not call toggleSidebar during presentation enter/exit',
  )

  // Case 5 (#F7): Extension Panel (ledger route) Presentation Mode also collapses and restores the outer sidebar
  expanded.setWorkbenchMode({ route: 'bio-viewer', stagePresentation: true })
  await expanded.flush()
  assert.equal(expanded.collapsed, true, 'expanded sidebar must collapse when entering Extension Panel presentation')
  expanded.setWorkbenchMode({ route: 'bio-viewer', stagePresentation: false })
  await expanded.flush()
  assert.equal(expanded.collapsed, false, 'sidebar must restore when exiting Extension Panel presentation')
  expanded.setWorkbenchMode({ route: 'bio-viewer', stagePresentation: true })
  await expanded.flush()
  assert.equal(expanded.collapsed, true)
  expanded.setWorkbenchMode({ route: 'canvas', stagePresentation: false })
  await expanded.flush()
  assert.equal(expanded.collapsed, false, 'switching from Extension Panel presentation back to canvas must restore sidebar')
})

test('Sidebar + 新建画布 lands directly without auto-opening rename form, and manual rename closes on Escape, outside pointerdown, and navigation (#F8)', async t => {
  const s = await mountSidebar(t, {
    activePanel: 'native-workbench',
    collapsed: false,
    projects: [
      { id: 'proj-1', name: '初始画布', archived: false },
      { id: 'proj-2', name: '对照画布', archived: false },
    ],
  })

  // 1. Clicking + 新建画布 creates and switches directly WITHOUT auto-opening inline rename form
  const addBtn = findOne(s.tree(), n => 'data-td-canvas-add' in n.props)
  assert.ok(addBtn, '+ 新建画布 button must render')
  addBtn.props.onClick()
  await s.flush(6)
  assert.equal(s.calls.some(c => c.kind === 'createProject'), true, 'clicking + 新建画布 must call createProject')
  assert.equal(
    findOne(s.tree(), n => 'data-td-canvas-rename-form' in (n?.props ?? {})),
    null,
    '+ 新建画布 must NOT auto-open canvasRenaming inline rename form',
  )

  const openManualRename = async (canvasId) => {
    const moreBtn = findOne(s.tree(), n => n.props?.['data-td-canvas-more'] === canvasId)
    assert.ok(moreBtn, `overflow button must render for ${canvasId}`)
    moreBtn.props.onClick()
    await s.flush()
    const renameMenuBtn = findOne(s.tree(), n => n.props?.['data-td-action'] === 'canvas-rename')
    assert.ok(renameMenuBtn, 'manual 重命名画布 menu item must render')
    renameMenuBtn.props.onClick()
    await s.flush()
    const form = findOne(s.tree(), n => n.props?.['data-td-canvas-rename-form'] === canvasId)
    assert.ok(form, 'manual rename must open [data-td-canvas-rename-form]')
    return form
  }

  // 2. Manual rename closes on Escape
  await openManualRename('proj-1')
  s.dispatchDocumentEvent('keydown', { key: 'Escape', isComposing: false, preventDefault() {} })
  await s.flush()
  assert.equal(
    findOne(s.tree(), n => 'data-td-canvas-rename-form' in (n?.props ?? {})),
    null,
    'Escape must close canvasRenaming',
  )

  // 3. Manual rename stays open on pointerdown INSIDE form, and closes on pointerdown OUTSIDE form
  await openManualRename('proj-1')
  s.dispatchDocumentEvent('pointerdown', {
    target: { closest: (sel) => (sel === '[data-td-canvas-rename-form]' ? {} : null) },
  })
  await s.flush()
  assert.ok(
    findOne(s.tree(), n => n.props?.['data-td-canvas-rename-form'] === 'proj-1'),
    'pointerdown inside [data-td-canvas-rename-form] must keep rename form open',
  )
  s.dispatchDocumentEvent('pointerdown', {
    target: { closest: () => null },
  })
  await s.flush()
  assert.equal(
    findOne(s.tree(), n => 'data-td-canvas-rename-form' in (n?.props ?? {})),
    null,
    'pointerdown outside [data-td-canvas-rename-form] must close rename form',
  )

  // 4. Switching active canvas closes manual rename form
  await openManualRename('proj-1')
  s.setActiveProject('proj-2')
  await s.flush(4)
  assert.equal(
    findOne(s.tree(), n => 'data-td-canvas-rename-form' in (n?.props ?? {})),
    null,
    'switching active canvas must close canvasRenaming',
  )

  // 5. Switching routes closes manual rename form
  await openManualRename('proj-2')
  s.setWorkbenchMode({ route: 'session' })
  await s.flush(4)
  assert.equal(
    findOne(s.tree(), n => 'data-td-canvas-rename-form' in (n?.props ?? {})),
    null,
    'switching route must close canvasRenaming',
  )
})

test('Sidebar search exposes #td-sidebar-search, expands on wb-focus-sidebar-search, and replaces 示例图集 with 默认画布 (#F12/#F13)', async t => {
  const s = await mountSidebar(t, {
    activePanel: 'native-workbench',
    collapsed: true,
    locale: 'zh',
    source: 'corpus',
  })

  const searchInput = findOne(s.tree(), n => 'data-td-workspaces-search' in (n?.props ?? {}))
  assert.ok(searchInput, 'sidebar search input must render')
  assert.equal(searchInput.props.id, 'td-sidebar-search')

  // Corpus label uses 默认画布 rather than 示例图集
  const corpusRow = findOne(s.tree(), n => 'data-td-corpus' in (n?.props ?? {}))
  assert.ok(corpusRow, 'corpus row must render when source is corpus')
  assert.equal(textOf(corpusRow), '默认画布')
  assert.equal(textOf(corpusRow).includes('示例图集'), false)

  // wb-focus-sidebar-search expands collapsed sidebar without switching routes
  assert.equal(s.collapsed, true)
  s.dispatchWindowEvent('wb-focus-sidebar-search')
  await s.flush(4)
  assert.equal(s.collapsed, false, 'wb-focus-sidebar-search must expand collapsed sidebar')
})
