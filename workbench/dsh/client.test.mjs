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
  let projectSource = options.source ?? 'project'
  let sessionSnapshot = options.sessions ?? { ids: [], byId: {} }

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
    openCanvas() { calls.push({ kind: 'openCanvas' }) },
    async snapshot() {
      return {
        activeId: projectRows[0]?.id ?? null,
        activeName: projectRows[0]?.name ?? null,
        source: projectSource,
        readOnly: false,
        switchingProject: false,
        projects: projectRows,
      }
    },
    subscribe(fn) { bridgeListeners.add(fn); return () => bridgeListeners.delete(fn) },
    async sessionAssociations() { return [] },
    subscribeSessionAssociations() { return () => {} },
    sessionLabel(session) { return session.title || session.id },
    async switchProject(id) { calls.push({ kind: 'switchProject', id }); return true },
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
    },
    uiSession: { sessionStatus: { getSnapshot: () => new Map(), subscribe: () => () => {} } },
    workspaces: {
      list: { getSnapshot: () => ({ phase: 'ready', state: 'ready', items: workspaceItems }), subscribe: () => () => {} },
      rename: async (id, title) => { calls.push({ kind: 'renameWorkspace', id, title }) },
      delete: async (id) => { calls.push({ kind: 'deleteWorkspace', id }) },
    },
    uiWorkspace: {
      openWorkspace: async (id) => { calls.push({ kind: 'openWorkspace', id }) },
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
    archivedSessionIds: [],
    pinnedSessionIds: [],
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
    dispatchWindowEvent(type, detail) {
      for (const fn of windowListeners.get(type) ?? []) fn({ type, detail })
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

test('clicking the Canvas tab switches back to the workbench panel and opens canvas both after and before bridge hydration', async t => {
  // Case 1: bridgeApi already hydrated
  const s = await mountSidebar(t, {
    activePanel: 'host-chat',
    collapsed: false,
    locale: 'zh',
    projects: [{ id: 'proj-alpha', name: '水稻耐盐试验', archived: false }],
  })

  const sessionsTab = findOne(s.tree(), n => n.props?.['data-td-browser-tab'] === 'sessions')
  const canvasTab = findOne(s.tree(), n => n.props?.['data-td-browser-tab'] === 'canvas')
  assert.equal(textOf(canvasTab), '画布')
  assert.equal(textOf(sessionsTab), '会话记录')

  // Switching to Sessions tab must NOT trigger canvas return
  sessionsTab.props.onClick()
  await s.flush()
  assert.deepEqual(s.calls.filter(c => c.kind === 'selectPanel' || c.kind === 'openCanvas'), [])
  assert.equal(s.activePanel, 'host-chat')

  // Switching to Canvas tab returns to workbench panel and calls openCanvas
  const canvasTabAfter = findOne(s.tree(), n => n.props?.['data-td-browser-tab'] === 'canvas')
  canvasTabAfter.props.onClick()
  await s.flush()
  assert.equal(s.activePanel, 'native-workbench')
  assert.deepEqual(
    s.calls.filter(c => c.kind === 'selectPanel' || c.kind === 'openCanvas'),
    [{ kind: 'selectPanel', panelId: 'native-workbench' }, { kind: 'openCanvas' }],
  )

  // English tab labels work cleanly too
  s.setLocale('en')
  assert.equal(textOf(findOne(s.tree(), n => n.props?.['data-td-browser-tab'] === 'canvas')), 'Canvas')
  assert.equal(textOf(findOne(s.tree(), n => n.props?.['data-td-browser-tab'] === 'sessions')), 'Session records')

  // Existing canvas row click still selects workbench panel and switches project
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

  // Case 2: clicking Canvas tab BEFORE bridgeApi has hydrated falls back to loadWorkbench()
  const deferred = await mountSidebar(t, {
    activePanel: 'host-chat',
    collapsed: false,
    workbenchLoadMode: 'deferred',
  })
  const deferredCanvasTab = findOne(deferred.tree(), n => n.props?.['data-td-browser-tab'] === 'canvas')
  deferredCanvasTab.props.onClick()
  await deferred.flush()
  assert.equal(deferred.activePanel, 'native-workbench', 'selectPanel must run immediately even before bridge hydration')
  assert.deepEqual(deferred.calls.filter(c => c.kind === 'openCanvas'), [])

  deferred.resolveWorkbench()
  await deferred.flush()
  assert.deepEqual(deferred.calls.filter(c => c.kind === 'openCanvas'), [{ kind: 'openCanvas' }],
    'openCanvas must run via loadWorkbench() fallback once the module resolves')

  // Case 3: sample corpus row still returns to workbench panel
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

test('clicking the Canvas tab surfaces an inline role="alert" error when loadWorkbench rejects and guards selectPanel failures', async t => {
  const failed = await mountSidebar(t, {
    activePanel: 'host-chat',
    collapsed: false,
    workbenchLoadMode: 'reject',
    workbenchError: new Error('canvas chunk unreachable'),
  })

  // Click Canvas tab while bridgeApi is null -> loadWorkbench() rejects and must surface an inline alert in Canvas tabpanel
  const canvasTab = findOne(failed.tree(), n => n.props?.['data-td-browser-tab'] === 'canvas')
  assert.ok(canvasTab, 'Canvas tab must render')
  canvasTab.props.onClick()
  await failed.flush()

  const canvasPanel = findOne(failed.tree(), n => n.props?.id === 'td-browser-canvas')
  assert.ok(canvasPanel, 'Canvas tabpanel must render')
  const alert = findOne(canvasPanel, n => n.props?.role === 'alert' && textOf(n).includes('canvas chunk unreachable'))
  assert.ok(alert, 'clicking Canvas tab when loadWorkbench() rejects must surface an inline role="alert" error in Canvas tabpanel')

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

test('workspace management disclosure sits at top slot directly above tabs, starts collapsed, and uses bounded-scroll Botanical tokens', async t => {
  const s = await mountSidebar(t, {
    activePanel: 'native-workbench',
    collapsed: false,
    locale: 'zh',
    workspaces: [
      { workspaceId: 'ws-1', title: '玉米干旱胁迫实验', sessionIds: ['s-1'] },
    ],
    defaultWorkspaceId: 'ws-1',
  })

  const section = findOne(s.tree(), n => n.tag === 'section' && 'data-td-workspaces' in n.props)
  assert.ok(section, 'workspaces browser section must render')

  const manageIdx = section.children.findIndex(n => n?.tag === 'details' && 'data-td-workspace-management' in (n.props ?? {}))
  const tabsIdx = section.children.findIndex(n => hasClass(n, 'dsh-td-ws-tabs'))
  const scrollIdx = section.children.findIndex(n => hasClass(n, 'dsh-td-ws-scroll'))
  assert.equal(manageIdx, 0, 'workspace management disclosure must sit at the top of the workspaces browser')
  assert.equal(tabsIdx, manageIdx + 1, 'canvas/sessions tabs must sit directly below workspace management')
  assert.ok(scrollIdx > tabsIdx, 'scroll container must remain below tabs')

  const disclosure = section.children[manageIdx]
  assert.equal(disclosure.props.open, false, 'workspace management disclosure must start collapsed by default')

  // Inline toggle opens and closes without moving the disclosure out of the top slot
  disclosure.props.onToggle({ currentTarget: { open: true } })
  await s.flush()
  const openedDisclosure = findOne(s.tree(), n => n.tag === 'details' && 'data-td-workspace-management' in n.props)
  assert.equal(openedDisclosure.props.open, true, 'toggling disclosure must open it inline')

  openedDisclosure.props.onToggle({ currentTarget: { open: false } })
  await s.flush()
  const closedDisclosure = findOne(s.tree(), n => n.tag === 'details' && 'data-td-workspace-management' in n.props)
  assert.equal(closedDisclosure.props.open, false, 'toggling disclosure again must collapse it')

  // Verify bounded height, flex:none, internal scroll, and Botanical light/dark tokens
  const css = s.styles.get('dsh-thoughtdag/workspaces.css')?.textContent ?? ''
  const manageRule = /\.dsh-td-ws-manage\{([^}]*)\}/.exec(css)?.[1] ?? ''
  assert.ok(manageRule.includes('flex:none'), '.dsh-td-ws-manage must set flex:none so it cannot crush .dsh-td-ws-scroll')
  assert.ok(/max-height:/.test(manageRule), '.dsh-td-ws-manage must set a bounded max-height')
  assert.ok(/overflow(-y)?:auto/.test(manageRule), '.dsh-td-ws-manage must scroll internally vertically')
  assert.ok(css.includes('.dsh-td-ws-manage-label'), 'CSS must style truncated summary label')
  assert.ok(css.includes('--td-card:') && css.includes('--td-badge-bg:') && css.includes('--td-badge-border:'),
    'CSS must define Botanical card and badge tokens')
  const darkBlock = /\[data-ds-dark-theme\]\s*\.dsh-td-sidebar\s*,\s*\[data-ds-dark-theme\]\s*\.dsh-td-ws\{([^}]*)\}/.exec(css)?.[1] ?? ''
  assert.ok(darkBlock.includes('--td-card:') && darkBlock.includes('--td-badge-bg:') && darkBlock.includes('--td-badge-ink:') && darkBlock.includes('--td-badge-border:'),
    'dark theme must define parity tokens for top workspace well and default badge on both .dsh-td-sidebar and .dsh-td-ws')
  assert.equal(/#6b5ce7|#efedf5/i.test(css), false, 'workspace management CSS must not introduce purple tokens')
})

test('workspace management summary renders matched default workspace with localized badge and falls back cleanly when unset or unmatched', async t => {
  // Case 1: defaultWorkspaceId matches a workspace with a title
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

  const summary = findOne(matched.tree(), n => n.tag === 'summary' && n.parent?.props && 'data-td-workspace-management' in n.parent.props)
  assert.ok(summary, 'workspace management summary must render')
  assert.ok(findOne(summary, n => n.tag === 'path' && n.props.d === 'M3 6h7l2 3h9v11H3z'),
    'summary must include folder icon')
  assert.ok(findOne(summary, n => n.tag === 'path' && n.props.d === 'M9 5l7 7-7 7'),
    'summary must include chevron icon')

  const labelEl = findOne(summary, n => hasClass(n, 'dsh-td-ws-manage-label'))
  assert.ok(labelEl, 'summary must render truncated label element')
  assert.equal(textOf(labelEl), '番茄抗寒转录组主工作区', 'summary label must trim and display matched default workspace title')
  assert.equal(labelEl.props.title, '番茄抗寒转录组主工作区', 'summary label must provide full title tooltip for truncation')

  const summaryBadgeZh = findOne(summary, n => hasClass(n, 'dsh-td-ws-default-tag'))
  assert.ok(summaryBadgeZh, 'summary must render default badge when matched')
  assert.equal(textOf(summaryBadgeZh), '默认')

  const rowBadgeZh = findOne(matched.tree(), n => 'data-td-workspace-default' in n.props)
  assert.ok(rowBadgeZh, 'matched workspace row must render default badge')
  assert.equal(textOf(rowBadgeZh), '默认')

  // Switch locale to English: both summary badge and row badge localize to Default
  matched.setLocale('en')
  const summaryEn = findOne(matched.tree(), n => n.tag === 'summary' && n.parent?.props && 'data-td-workspace-management' in n.parent.props)
  assert.equal(textOf(findOne(summaryEn, n => hasClass(n, 'dsh-td-ws-default-tag'))), 'Default')
  assert.equal(textOf(findOne(matched.tree(), n => 'data-td-workspace-default' in n.props)), 'Default')

  // Case 2: matched default workspace has blank title -> falls back to workspaceId
  matched.setWorkspaces([
    { workspaceId: 'ws-a', title: '   ', sessionIds: [] },
  ])
  const blankSummary = findOne(matched.tree(), n => n.tag === 'summary' && n.parent?.props && 'data-td-workspace-management' in n.parent.props)
  const blankLabel = findOne(blankSummary, n => hasClass(n, 'dsh-td-ws-manage-label'))
  assert.equal(textOf(blankLabel), 'ws-a', 'blank workspace title must fall back to workspaceId')
  assert.equal(blankLabel.props.title, 'ws-a')
  assert.ok(findOne(blankSummary, n => hasClass(n, 'dsh-td-ws-default-tag')),
    'matched workspace with blank title still shows default badge')

  // Case 3: defaultWorkspaceId does not match any workspace in workspaceItems -> fallback without badge
  matched.setLocale('zh')
  matched.setWorkspaces([
    { workspaceId: 'ws-other', title: '其他工作区', sessionIds: [] },
  ])
  const unmatchedSummaryZh = findOne(matched.tree(), n => n.tag === 'summary' && n.parent?.props && 'data-td-workspace-management' in n.parent.props)
  assert.equal(textOf(findOne(unmatchedSummaryZh, n => hasClass(n, 'dsh-td-ws-manage-label'))), '工作区管理')
  assert.equal(findOne(unmatchedSummaryZh, n => hasClass(n, 'dsh-td-ws-default-tag')), null,
    'unmatched defaultWorkspaceId must not render default badge in summary')

  matched.setLocale('en')
  const unmatchedSummaryEn = findOne(matched.tree(), n => n.tag === 'summary' && n.parent?.props && 'data-td-workspace-management' in n.parent.props)
  assert.equal(textOf(findOne(unmatchedSummaryEn, n => hasClass(n, 'dsh-td-ws-manage-label'))), 'Workspace management')
  assert.equal(findOne(unmatchedSummaryEn, n => hasClass(n, 'dsh-td-ws-default-tag')), null)

  // Case 4: no defaultWorkspaceId configured (null) -> fallback without badge
  const unset = await mountSidebar(t, {
    activePanel: 'native-workbench',
    collapsed: false,
    locale: 'zh',
    workspaces: [{ workspaceId: 'ws-1', title: '研究工作区', sessionIds: [] }],
    defaultWorkspaceId: null,
  })
  const unsetSummary = findOne(unset.tree(), n => n.tag === 'summary' && n.parent?.props && 'data-td-workspace-management' in n.parent.props)
  assert.ok(findOne(unsetSummary, n => n.tag === 'path' && n.props.d === 'M3 6h7l2 3h9v11H3z'))
  assert.equal(textOf(findOne(unsetSummary, n => hasClass(n, 'dsh-td-ws-manage-label'))), '工作区管理')
  assert.equal(findOne(unsetSummary, n => hasClass(n, 'dsh-td-ws-default-tag')), null)
  assert.ok(findOne(unsetSummary, n => n.tag === 'path' && n.props.d === 'M9 5l7 7-7 7'))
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

  // Initial onboarding GET synced the top summary header to ws-1
  assert.ok(s.calls.some(c => c.kind === 'getOnboarding' && c.url === '/thoughtdag/api/workbench/state/workspace-onboarding'))
  const summaryLabel = () => textOf(findOne(s.tree(), n => 'data-td-workspace-summary-label' in n.props))
  const summaryBadge = () => findOne(s.tree(), n => 'data-td-workspace-summary-default' in n.props)
  assert.equal(summaryLabel(), '拟南芥代谢组')
  assert.equal(textOf(summaryBadge()), '默认')

  // Open the top disclosure inline
  const disclosure = findOne(s.tree(), n => n.tag === 'details' && 'data-td-workspace-management' in n.props)
  disclosure.props.onToggle({ currentTarget: { open: true } })
  await s.flush()

  // 1. Clicking a workspace row opens that workspace
  const row2 = findOne(s.tree(), n => n.props?.['data-td-workspace'] === 'ws-2')
  assert.ok(row2, 'workspace row must render inside top disclosure')
  row2.props.onClick()
  await s.flush()
  assert.deepEqual(s.calls.filter(c => c.kind === 'openWorkspace'), [{ kind: 'openWorkspace', id: 'ws-2' }])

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

  // 3. Switching default workspace via ws-2 row menu persists PUT, emits event, opens ws-2, and immediately updates top summary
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
  assert.equal(summaryLabel(), '小麦抗锈病', 'top summary header must update immediately after setting new default workspace')
  assert.equal(textOf(summaryBadge()), '默认')

  // Row default badge moved to ws-2
  const ws2Item = findOne(s.tree(), n => n.props?.['data-td-workspace-item'] === 'ws-2')
  const ws1Item = findOne(s.tree(), n => n.props?.['data-td-workspace-item'] === 'ws-1')
  assert.ok(findOne(ws2Item, n => 'data-td-workspace-default' in n.props))
  assert.equal(findOne(ws1Item, n => 'data-td-workspace-default' in n.props), null)

  // 4. External wb-default-workspace-changed event updates top summary (switch back to ws-1, then clear)
  s.dispatchWindowEvent('wb-default-workspace-changed', { defaultWorkspaceId: 'ws-1' })
  await s.flush()
  assert.equal(summaryLabel(), '拟南芥代谢组', 'external wb-default-workspace-changed event must update top summary')
  assert.equal(textOf(summaryBadge()), '默认')

  s.dispatchWindowEvent('wb-default-workspace-changed', { defaultWorkspaceId: null })
  await s.flush()
  assert.equal(summaryLabel(), '工作区管理', 'clearing defaultWorkspaceId via event must fall back to localized manage label')
  assert.equal(summaryBadge(), null, 'clearing defaultWorkspaceId must remove summary default badge')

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

test('collapsed sidebar rail replaces home button with workspace management folder icon that expands sidebar and opens disclosure in sync', async t => {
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

  // Verify collapsed top rail structure and strict sibling ordering:
  // Brand bar (brand mark button, expand toggle button) -> workspace management folder icon -> browser (hidden) -> footer (tools icon + account)
  const brandIndex = aside.children.findIndex(n => hasClass(n, 'dsh-td-sidebar-brand'))
  const wsToggleIndex = aside.children.findIndex(n => 'data-td-sidebar-workspaces-toggle' in (n?.props ?? {}))
  const browserIndex = aside.children.findIndex(n => hasClass(n, 'dsh-td-sidebar-browser'))
  const footIndex = aside.children.findIndex(n => hasClass(n, 'dsh-td-sidebar-foot'))
  assert.equal(brandIndex, 0, 'brand bar must be first in collapsed rail')
  assert.equal(wsToggleIndex, brandIndex + 1, 'workspace management folder icon must sit directly below .dsh-td-sidebar-brand')
  assert.ok(browserIndex > wsToggleIndex && footIndex > browserIndex, 'browser and footer must follow top rail controls')

  // No old home button, no expanded return bar, no extra stacked rail icons
  assert.equal(findOne(aside, n => hasClass(n, 'dsh-td-sidebar-home')), null)
  assert.equal(findOne(aside, n => 'data-td-sidebar-return' in n.props), null)
  assert.equal(findOne(aside, n => 'data-td-workspaces-rail' in n.props), null)

  // Inspect exact visible buttons across the collapsed rail in document order
  const visibleButtons = findAll(aside, n => n.tag === 'button' && !isHiddenInTree(n))
  assert.equal(visibleButtons.length, 4, 'collapsed rail must render exactly brand mark, expand toggle, workspace folder icon, and bottom tools icon')
  assert.ok('data-td-sidebar-brand-home' in visibleButtons[0].props, '1st visible rail button must be brand mark')
  assert.ok('data-td-sidebar-toggle' in visibleButtons[1].props, '2nd visible rail button must be expand toggle')
  assert.ok('data-td-sidebar-workspaces-toggle' in visibleButtons[2].props, '3rd visible rail button must be workspace management folder icon')
  assert.equal(visibleButtons[3].props['aria-label'], '工具与管理', '4th visible rail button must be bottom tools icon')

  const wsToggleBtn = visibleButtons[2]
  assert.equal(wsToggleBtn.props.type, 'button')
  assert.equal(hasClass(wsToggleBtn, 'dsh-td-sidebar-icon'), true)
  assert.equal(wsToggleBtn.props.hidden, false)
  assert.equal(wsToggleBtn.props['aria-label'], '工作区管理')
  assert.equal(wsToggleBtn.props.title, '工作区管理')
  assert.ok(findOne(wsToggleBtn, n => n.tag === 'path' && n.props.d === 'M3 6h7l2 3h9v11H3z'),
    'workspace management rail button must render folder icon')

  // English localization for collapsed folder icon
  s.setLocale('en')
  const wsToggleEn = findOne(s.tree(), n => 'data-td-sidebar-workspaces-toggle' in n.props)
  assert.equal(wsToggleEn.props['aria-label'], 'Workspace management')
  assert.equal(wsToggleEn.props.title, 'Workspace management')
  s.setLocale('zh')

  // Workspace management disclosure starts closed while collapsed
  const initialDisclosure = findOne(s.tree(), n => n.tag === 'details' && 'data-td-workspace-management' in n.props)
  assert.equal(initialDisclosure.props.open, false)

  // Clicking collapsed brand mark button returns directly to canvas WITHOUT expanding sidebar or opening workspace management
  const collapsedBrandBtn = findOne(s.tree(), n => 'data-td-sidebar-brand-home' in n.props)
  collapsedBrandBtn.props.onClick()
  await s.flush()
  assert.equal(s.activePanel, 'native-workbench')
  assert.equal(s.collapsed, true, 'collapsed brand button must not expand sidebar')
  assert.deepEqual(
    s.calls.filter(c => c.kind === 'openCanvas' || c.kind === 'selectPanel' || c.kind === 'toggleSidebar'),
    [{ kind: 'openCanvas' }, { kind: 'selectPanel', panelId: 'native-workbench' }],
  )
  assert.equal(findOne(s.tree(), n => n.tag === 'details' && 'data-td-workspace-management' in n.props).props.open, false,
    'collapsed brand button must not open workspace management')

  // Clicking collapsed folder icon expands sidebar AND opens workspace management disclosure
  s.calls.length = 0
  const folderBtn = findOne(s.tree(), n => 'data-td-sidebar-workspaces-toggle' in n.props)
  folderBtn.props.onClick()
  await s.flush()
  assert.equal(s.collapsed, false, 'clicking collapsed workspace folder icon must expand sidebar')
  assert.deepEqual(s.calls.filter(c => c.kind === 'toggleSidebar'), [{ kind: 'toggleSidebar' }])
  assert.equal(findOne(s.tree(), n => 'data-td-sidebar-workspaces-toggle' in n.props).props.hidden, true,
    'workspace folder rail button must be hidden once sidebar is expanded')

  const expandedDisclosure = findOne(s.tree(), n => n.tag === 'details' && 'data-td-workspace-management' in n.props)
  assert.equal(expandedDisclosure.props.open, true,
    'clicking collapsed workspace folder icon must open top workspace management disclosure')

  // User can manually close and re-open the disclosure cleanly while expanded (controlled state stays synced)
  expandedDisclosure.props.onToggle({ currentTarget: { open: false } })
  await s.flush()
  const closedDisclosure = findOne(s.tree(), n => n.tag === 'details' && 'data-td-workspace-management' in n.props)
  assert.equal(closedDisclosure.props.open, false, 'manual close must synchronize back to sidebar state')

  closedDisclosure.props.onToggle({ currentTarget: { open: true } })
  await s.flush()
  assert.equal(findOne(s.tree(), n => n.tag === 'details' && 'data-td-workspace-management' in n.props).props.open, true,
    'manual re-open must synchronize back to sidebar state')

  // Close, collapse sidebar again, and click folder icon once more -> expands and opens again
  findOne(s.tree(), n => n.tag === 'details' && 'data-td-workspace-management' in n.props).props.onToggle({ currentTarget: { open: false } })
  await s.flush()
  s.setCollapsed(true)
  findOne(s.tree(), n => 'data-td-sidebar-workspaces-toggle' in n.props).props.onClick()
  await s.flush()
  assert.equal(s.collapsed, false)
  assert.equal(findOne(s.tree(), n => n.tag === 'details' && 'data-td-workspace-management' in n.props).props.open, true)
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

  const disclosure = findOne(s.tree(), n => n.tag === 'details' && 'data-td-workspace-management' in n.props)
  assert.ok(disclosure, 'standalone WorkbenchWorkspaces must render workspace management disclosure')
  assert.equal(disclosure.props.open, false, 'standalone WorkbenchWorkspaces must start closed')

  disclosure.props.onToggle({ currentTarget: { open: true } })
  await s.flush()
  assert.equal(findOne(s.tree(), n => n.tag === 'details' && 'data-td-workspace-management' in n.props).props.open, true,
    'standalone WorkbenchWorkspaces must open independently on toggle')

  findOne(s.tree(), n => n.tag === 'details' && 'data-td-workspace-management' in n.props).props.onToggle({ currentTarget: { open: false } })
  await s.flush()
  assert.equal(findOne(s.tree(), n => n.tag === 'details' && 'data-td-workspace-management' in n.props).props.open, false,
    'standalone WorkbenchWorkspaces must close independently on toggle')

  // Controlled mode: onToggle notifies parent without triggering a redundant internal state rerender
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
  const controlledDisclosure = findOne(treeBefore, n => n.tag === 'details' && 'data-td-workspace-management' in n.props)
  assert.equal(controlledDisclosure.props.open, false)
  controlledDisclosure.props.onToggle({ currentTarget: { open: true } })
  await controlled.flush()
  assert.deepEqual(observed, [true], 'controlled disclosure must still notify onWorkspaceManagementOpenChange')
  assert.equal(controlled.tree(), treeBefore,
    'controlled disclosure must not trigger a redundant internal wsManageOpen state rerender')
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

  // 5. All component rules outside the two theme token blocks route colors through --td-* variables (no hardcoded hex literals)
  const componentCss = css
    .replace(/(?:^|\n)\.dsh-td-sidebar\s*,\s*\.dsh-td-ws\{[^}]*\}/g, '')
    .replace(/\[data-ds-dark-theme\]\s*\.dsh-td-sidebar\s*,\s*\[data-ds-dark-theme\]\s*\.dsh-td-ws\{[^}]*\}/g, '')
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
    let discoverImpl = options.discoverImpl ?? (async (_ns, req) => ({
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
