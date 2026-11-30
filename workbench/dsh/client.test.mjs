import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { Script } from 'node:vm'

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

test('researchMaterials.readWorkspaceText calls GET /thoughtdag/api/materials/workspace-read and normalizes responses', async t => {
  const fetchCalls = []
  let nextRes = {
    ok: true,
    status: 200,
    async json() {
      return {
        path: 'research/literature-reviews/out.md',
        name: 'out.md',
        size: 12,
        truncated: false,
        content: '# Literature\n',
      }
    },
  }
  const cleanups = []
  const ctx = {
    sessions: { list: { getSnapshot: () => ({ byId: {} }) }, retain: () => ({ ready: Promise.resolve({}), release() {} }) },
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
      fetchCalls.push({ url, options })
      return nextRes
    },
  })
  plugin.apply(ctx)
  t.after(() => { for (const cleanup of cleanups.reverse()) cleanup?.() })

  const host = window.__dshThoughtDagHost
  const ok = JSON.parse(JSON.stringify(await host.researchMaterials.readWorkspaceText({
    workspaceId: 'ws-1',
    path: 'research/literature-reviews/out.md',
  })))
  assert.equal(fetchCalls[0].url, '/thoughtdag/api/materials/workspace-read?workspaceId=ws-1&path=research%2Fliterature-reviews%2Fout.md')
  assert.equal(fetchCalls[0].options.method, 'GET')
  assert.equal(fetchCalls[0].options.credentials, 'same-origin')
  assert.deepEqual(ok, {
    ok: true,
    path: 'research/literature-reviews/out.md',
    name: 'out.md',
    size: 12,
    truncated: false,
    content: '# Literature\n',
  })

  nextRes = { ok: false, status: 403, async json() { return { error: 'target escapes workspace' } } }
  const err = JSON.parse(JSON.stringify(await host.researchMaterials.readWorkspaceText({
    workspaceId: 'ws-1',
    path: 'research/escape.md',
  })))
  assert.deepEqual(err, { ok: false, status: 403, error: 'target escapes workspace' })

  const badInput = JSON.parse(JSON.stringify(await host.researchMaterials.readWorkspaceText({ workspaceId: '', path: 'a.md' })))
  assert.equal(badInput.ok, false)
  assert.equal(badInput.status, 400)
})

test('canvasExecution.create passes through custom cwd and bridges subagents, streamEvents, and openWorkspacePath', async t => {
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
      if (url === '/thoughtdag/api/materials/open-path') {
        return { ok: true, status: 200, async json() { return { ok: true, workspaceId: 'ws-1', path: '.phytory/work/triage/01-item.md', resolvedPath: '/tmp/ws/.phytory/work/triage/01-item.md' } } }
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

  const opened = await host.researchMaterials.openWorkspacePath({ workspaceId: 'ws-1', path: '.phytory/work/triage/01-item.md' })
  assert.equal(opened.ok, true)
  assert.equal(opened.path, '.phytory/work/triage/01-item.md')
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
