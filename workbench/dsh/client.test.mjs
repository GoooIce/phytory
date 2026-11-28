import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { Script } from 'node:vm'
import { buildConsultationPrompt } from '../../packages/workbench-protocols/src/research-consultation-schema.mjs'

const source = await readFile(new URL('./client.js', import.meta.url), 'utf8')

/** Load the actual adapter with native session services; no DOM render, bundle,
 * provider, server or network is started by this test. */
function adapter(t, initialPreset = 'research-consultation') {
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

test('native session creation chooses consultation/opportunity and defaults to standard without domain extensions', async t => {
  const f = adapter(t)
  for (const [options, expected] of [
    [{ protocol: 'research-consultation.v1', researchTask: true }, 'research-consultation'],
    [{ protocol: 'research-opportunity.v1' }, 'research-opportunity'],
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

test('native submit sends original goal and full compiled prompt in the exact consultation admission', async t => {
  const f = adapter(t)
  const observer = await f.api.observe(f.sessionId, () => {})
  const goal = '解释选中的已有证据'
  const text = buildConsultationPrompt({ goal, contextText: '原请求：衡水品种；旧咨询：先核对用途；已有证据：n=120。' })
  const task = { protocol: 'research-consultation.v1', taskId: 'task-1', maxCalls: 2, deadlineMs: 10000, goal,
    // Obsolete properties must not leak from a reused frontend draft.
    datasetVersion: 'ds1', sourceUrl: 'https://example.org', promptText: 'stale', sessionId: 'foreign', requestId: 'foreign' }
  const result = await observer.submit(text, async id => { f.calls.push({ kind: 'before', id }) }, task)
  assert.equal(result.accepted, true)
  assert.deepEqual(f.calls.map(call => call.kind), ['begin', 'before', 'admit', 'prompt'])
  assert.deepEqual(f.calls[2].body, { protocol: 'research-consultation.v1', taskId: 'task-1', maxCalls: 2,
    deadlineMs: 10000, goal, promptText: text, sessionId: f.sessionId, requestId: f.requestId })
  assert.equal(f.calls[3].parts[0].text, text)
  assert.equal(f.calls[3].id, f.requestId)
  assert.equal(task.promptText, 'stale')
  observer.release()
})

test('wrong native preset prevents consultation admission and submission', async t => {
  const f = adapter(t, 'relation-research')
  const observer = await f.api.observe(f.sessionId, () => {})
  await assert.rejects(observer.submit('prompt', async () => {}, { protocol: 'research-consultation.v1' }), /preset/)
  assert.deepEqual(f.calls, [])
  observer.release()
})

test('failed admission abandons the native submission and never sends the prompt', async t => {
  const f = adapter(t)
  f.rejectAdmission()
  const observer = await f.api.observe(f.sessionId, () => {})
  await assert.rejects(observer.submit('prompt', async () => {}, { protocol: 'research-consultation.v1', goal: 'goal' }), /409/)
  assert.deepEqual(f.calls.map(call => call.kind), ['begin', 'admit', 'abandon'])
  observer.release()
})

test('existing opportunity and investigation admissions retain their protocol-specific fields', async t => {
  for (const [protocol, preset, extra] of [
    ['research-opportunity.v1', 'research-opportunity', { goal: 'goal', sourceUrl: 'https://example.org' }],
    ['investigation.v1', 'standard', { datasetVersion: 'ds1' }],
  ]) {
    const f = adapter(t, preset), observer = await f.api.observe(f.sessionId, () => {})
    const task = { protocol, taskId: 'task-1', maxCalls: 3, deadlineMs: 10000, ...extra }
    await observer.submit('original prompt', async () => {}, task)
    assert.deepEqual(f.calls.find(call => call.kind === 'admit').body,
      { ...task, promptText: 'original prompt', sessionId: f.sessionId, requestId: f.requestId })
    observer.release()
  }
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
                  name: 'ask-hl',
                  description: '禾络科研领航',
                  source: 'project-dsh',
                  path: '/ws/one/.dsh/skills/ask-hl/SKILL.md',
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
      name: 'ask-hl',
      description: '禾络科研领航',
      source: 'project-dsh',
      path: '/ws/one/.dsh/skills/ask-hl/SKILL.md',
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
