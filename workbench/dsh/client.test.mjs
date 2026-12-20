import test from 'node:test'
import assert from 'node:assert/strict'
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  WORKBENCH_PANEL_ID,
  classifyCuaPendingInteraction,
  createHostBridge,
  foldLiveCanvasAnswers,
  inferSkillSource,
  localizeHostPreset,
  matchWorkspaceFileReferences,
  normalizeHostSkill,
  normalizeModelCatalogResponse,
  parseExplicitModelTarget,
  resolvePresetForCreate,
  resolveWorkbenchDevOrigin,
} from './client-src/host-bridge.mjs'
import { PHYTORY_THEME_KEY } from './client-src/sidebar-shell.mjs'
import {
  DSH_THOUGHTDAG_INJECT,
  HOST_SHELL_CSS_ID,
} from './client-src/entry.mjs'
import { checkDshClientBundle, compileDshClientBundle, validateClientCssSyntax } from '../scripts/build_dsh_client.mjs'
import { clientCssText } from './client-test-helpers.mjs'

const compiledBundleSource = await readFile(new URL('./client.js', import.meta.url), 'utf8')

// ---------------------------------------------------------------------------
// 1. Host Execution & Workspace Bridge pure + direct adapter tests
// ---------------------------------------------------------------------------

test('host-bridge pure helpers: stream folding, preset resolution, model catalog, skill source, file matching, dev origin', () => {
  const chunk = (turn, attemptId, value) => ({
    type: 'transient',
    event: { type: 'assistant/live-chunk', data: { turn, step: 1, attemptId, chunk: value } },
  })
  const folded = foldLiveCanvasAnswers('s-1', [
    chunk(7, 'a', { type: 'block-start', index: 0, blockType: 'text' }),
    chunk(7, 'a', { type: 'text-delta', index: 0, text: '首段' }),
    chunk(7, 'a', { type: 'reasoning-delta', index: 1, text: '不可展示' }),
    chunk(7, 'a', { type: 'text-delta', index: 0, text: '补充' }),
  ])
  assert.deepEqual(folded, [{ sessionId: 's-1', turn: 7, step: 1, attemptId: 'a', text: '首段补充' }])

  const settled = foldLiveCanvasAnswers('s-1', [
    chunk(7, 'a', { type: 'block-start', index: 0, blockType: 'text' }),
    chunk(7, 'a', { type: 'text-delta', index: 0, text: '已提交的片段' }),
    { type: 'event', event: { type: 'assistant/message', data: { turn: 7, step: 1 } } },
  ])
  assert.deepEqual(settled, [])

  assert.equal(localizeHostPreset({ id: 'standard', name: 'standard', description: '', isDefault: true }).name, '标准模式')
  assert.equal(localizeHostPreset({ id: 'ptc', name: 'dsh 通用模式', description: '' }).name, 'PTC 模式')
  assert.equal(localizeHostPreset({ id: 'custom', name: '自定义', description: '说明' }).name, '自定义')

  assert.equal(resolvePresetForCreate({ agentPreset: 'default' }), undefined)
  assert.equal(resolvePresetForCreate({ agentPreset: 'custom-mode' }), 'custom-mode')
  assert.equal(resolvePresetForCreate({ protocol: 'investigation.v1', compareExplanations: true }, { 'investigation.v1:compare': 'cmp' }), 'cmp')
  assert.equal(resolvePresetForCreate(undefined), 'standard')

  assert.deepEqual(parseExplicitModelTarget('deepseek::deepseek-reasoner'), { provider: 'deepseek', modelId: 'deepseek-reasoner' })
  assert.deepEqual(parseExplicitModelTarget('harness/agent/openai/gpt-4o'), { provider: 'openai', modelId: 'gpt-4o' })
  assert.equal(parseExplicitModelTarget('harness/agent'), null)

  const catalog = normalizeModelCatalogResponse({
    groups: [
      { id: 'ds', name: 'DeepSeek', models: [{ id: 'r1', name: 'R1', reasoning: { efforts: ['low', { id: 'high', name: 'High' }], defaultEffort: 'high' } }] },
    ],
    default: { provider: 'ds', model: 'r1', reasoningEffort: 'high' },
  })
  assert.equal(catalog.models[0].id, 'ds::r1')
  assert.deepEqual(catalog.models[0].efforts, ['low', 'high'])
  assert.deepEqual(catalog.default, { provider: 'ds', model: 'r1', reasoningEffort: 'high' })

  assert.equal(inferSkillSource('/Users/example/.dsh/skills/a/SKILL.md'), 'user-dsh')
  assert.equal(inferSkillSource('/Users/example/.agents/skills/a/SKILL.md'), 'user-agents')
  assert.equal(inferSkillSource('/repo/.dsh/skills/a/SKILL.md'), 'project-dsh')
  assert.equal(inferSkillSource('/repo/.agents/skills/a/SKILL.md'), 'project-agents')
  assert.equal(normalizeHostSkill({ name: 's1', path: '/repo/.dsh/skills/s1/SKILL.md', modelInvocable: false }).source, 'project-dsh')

  assert.deepEqual(
    matchWorkspaceFileReferences([{ path: 'data/a.csv', kind: 'file' }, { path: 'data/a.csv', kind: 'directory' }], 'a.csv', false),
    { status: 'matched', workspacePath: 'data/a.csv', candidates: ['data/a.csv'] },
  )
  assert.deepEqual(
    matchWorkspaceFileReferences([{ path: 'x/dup.csv', kind: 'file' }, { path: 'y/dup.csv', kind: 'file' }], 'dup.csv', false),
    { status: 'ambiguous', candidates: ['x/dup.csv', 'y/dup.csv'] },
  )

  assert.equal(resolveWorkbenchDevOrigin({ storage: { getItem: () => 'on' } }), 'http://127.0.0.1:5173')
  assert.equal(resolveWorkbenchDevOrigin({ storage: { getItem: () => 'off' }, transport: { workbenchDevOrigin: 'http://localhost:5173' } }), null)
  assert.equal(resolveWorkbenchDevOrigin({ transport: { workbenchDevOrigin: 'https://evil.example' } }), null)
})

function makeBridgeFixture(initialPreset = 'standard', overrides = {}) {
  const calls = []
  let entries = []
  let eventListener
  const eventSource = {
    getSnapshot: () => ({ entries }),
    subscribe(listener) {
      eventListener = listener
      return () => { eventListener = undefined }
    },
  }
  let preset = initialPreset
  let admissionOk = true
  const sessionId = 'session-1'
  const requestId = 'native-request-1'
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
  const bridge = createHostBridge({
    sessions: {
      list: { getSnapshot: () => ({ byId: { [sessionId]: { id: sessionId } } }) },
      create(value) { calls.push({ kind: 'create', value: structuredClone(value) }); return sessionId },
      retain() { return { ready: Promise.resolve({ session, eventSource }), release() { calls.push({ kind: 'release' }) } } },
      ...(overrides.sessions ?? {}),
    },
    uiSession: overrides.uiSession ?? { sessionStatus: { getSnapshot: () => new Map(), subscribe: () => () => {} } },
    uiWorkspace: overrides.uiWorkspace ?? null,
    workspaces: overrides.workspaces ?? null,
    layout: overrides.layout ?? {},
    getRemoteSession: overrides.getRemoteSession ?? (() => null),
    getRemotePresets: overrides.getRemotePresets ?? (() => null),
    getRemoteSkills: overrides.getRemoteSkills ?? (() => null),
    getRemoteFileRefs: overrides.getRemoteFileRefs ?? (() => null),
    fetchImpl: overrides.fetchImpl ?? (async (url, options) => {
      if (url === '/thoughtdag/api/research-tasks/admit') {
        calls.push({ kind: 'admit', url, body: JSON.parse(options.body) })
        return { ok: admissionOk, status: admissionOk ? 200 : 409 }
      }
      return { ok: false, status: 404, async json() { return {} } }
    }),
  })
  return {
    bridge,
    api: bridge.canvasExecution,
    calls,
    sessionId,
    requestId,
    setPreset(value) { preset = value },
    rejectAdmission() { admissionOk = false },
    events(value) { entries = value; eventListener?.() },
  }
}

test('native observer exposes only real text deltas from its session and stops after release', async () => {
  const f = makeBridgeFixture()
  const snapshots = []
  const observer = await f.api.observe(f.sessionId, value => snapshots.push(value))
  const chunk = (turn, attemptId, value) => ({
    type: 'transient',
    event: { type: 'assistant/live-chunk', data: { turn, step: 1, attemptId, chunk: value } },
  })
  f.events([
    chunk(7, 'a', { type: 'block-start', index: 0, blockType: 'text' }),
    chunk(7, 'a', { type: 'text-delta', index: 0, text: '首段' }),
    chunk(7, 'a', { type: 'reasoning-delta', index: 1, text: '不可展示' }),
  ])
  assert.deepEqual(snapshots.at(-1).liveAnswers, [
    { sessionId: f.sessionId, turn: 7, step: 1, attemptId: 'a', text: '首段' },
  ])
  f.events([
    chunk(7, 'a', { type: 'block-start', index: 0, blockType: 'text' }),
    chunk(7, 'a', { type: 'text-delta', index: 0, text: '首段' }),
    chunk(7, 'a', { type: 'text-delta', index: 0, text: '第二段' }),
    chunk(7, 'a', { type: 'block-end', index: 0, block: { type: 'text', text: '首段第二段' } }),
  ])
  assert.equal(snapshots.at(-1).liveAnswers[0].text, '首段第二段')
  f.events([
    chunk(7, 'a', { type: 'text-delta', index: 0, text: '已提交的片段' }),
    { type: 'event', event: { type: 'assistant/message', data: { turn: 7, step: 1 } } },
  ])
  assert.deepEqual(snapshots.at(-1).liveAnswers, [])
  observer.release()
  const count = snapshots.length
  f.events([chunk(7, 'a', { type: 'text-delta', index: 0, text: '不可投递' })])
  assert.equal(snapshots.length, count)
})

test('native session creation defaults to standard and listPresets returns clean built-in roster without /api/workbench/extensions requests', async () => {
  let fetchedExtensions = false
  const f = makeBridgeFixture('standard', {
    fetchImpl: async (url) => {
      if (url === '/thoughtdag/api/workbench/extensions') {
        fetchedExtensions = true
      }
      return { ok: false, status: 404, async json() { return {} } }
    },
  })
  for (const [options, expected] of [
    [{ protocol: 'research-consultation.v1', researchTask: true }, 'standard'],
    [{ protocol: 'research-opportunity.v1' }, 'standard'],
    [{ protocol: 'investigation.v1' }, 'standard'],
    [{ protocol: 'investigation.v1', compareExplanations: true }, 'standard'],
    [{ researchTask: true }, 'standard'],
    [{ agentPreset: 'ptc' }, 'ptc'],
    [undefined, 'standard'],
  ]) {
    await f.api.create(options)
    assert.equal(f.calls.at(-1).value.agentPreset, expected)
  }

  const fallback = await f.api.listPresets()
  assert.deepEqual(fallback.map(p => p.id), ['standard'])
  assert.equal(fallback[0].name, '标准模式')
  assert.equal(f.api.getRegisteredPresets, undefined)
  assert.equal(fetchedExtensions, false)
})

test('preset guard, failed admission abandon, and investigation protocol field preservation', async () => {
  const wrong = makeBridgeFixture('other-preset')
  const wrongObs = await wrong.api.observe(wrong.sessionId, () => {})
  await assert.rejects(
    wrongObs.submit('prompt', async () => {}, { protocol: 'investigation.v1', taskId: 'task-1', maxCalls: 3, deadlineMs: 10000, datasetVersion: 'ds1' }),
    /preset/,
  )
  assert.deepEqual(wrong.calls, [])
  wrongObs.release()

  const denied = makeBridgeFixture('standard')
  denied.rejectAdmission()
  const deniedObs = await denied.api.observe(denied.sessionId, () => {})
  await assert.rejects(
    deniedObs.submit('prompt', async () => {}, { protocol: 'investigation.v1', taskId: 'task-1', maxCalls: 3, deadlineMs: 10000, datasetVersion: 'ds1' }),
    /409/,
  )
  assert.deepEqual(denied.calls.map(call => call.kind), ['begin', 'admit', 'abandon'])
  deniedObs.release()

  const ok = makeBridgeFixture('standard')
  const okObs = await ok.api.observe(ok.sessionId, () => {})
  const task = { protocol: 'investigation.v1', taskId: 'task-1', maxCalls: 3, deadlineMs: 10000, datasetVersion: 'ds1' }
  const result = await okObs.submit('original prompt', async id => { ok.calls.push({ kind: 'before', id }) }, task)
  assert.equal(result.accepted, true)
  assert.deepEqual(ok.calls.map(call => call.kind), ['begin', 'before', 'admit', 'prompt'])
  assert.deepEqual(ok.calls.find(call => call.kind === 'admit').body, {
    ...task,
    promptText: 'original prompt',
    sessionId: ok.sessionId,
    requestId: ok.requestId,
  })
  okObs.release()
})

test('canvasExecution.listSkills bridges in-page remote.skills preserving source/path/modelInvocable with zero /thoughtdag/api/skills HTTP requests', async () => {
  const fetchCalls = []
  const remoteSkills = {
    async list({ sessionId }) {
      return {
        ok: true,
        value: {
          skills: [
            { name: 'paper-plot', description: '期刊排版图', path: '/repo/.dsh/skills/paper-plot/SKILL.md', modelInvocable: false },
            { name: 'external-global', description: `session:${sessionId}`, path: '/Users/dev/.agents/skills/external-global/SKILL.md', modelInvocable: true },
          ],
        },
      }
    },
  }
  const { api } = makeBridgeFixture('standard', {
    getRemoteSkills: () => remoteSkills,
    fetchImpl: async (url, options) => {
      fetchCalls.push({ url, options })
      return { ok: false, status: 503, async json() { return { error: 'unavailable' } } }
    },
  })

  const withoutSession = await api.listSkills({ workspaceId: 'ws-1' })
  assert.deepEqual(withoutSession, [])
  assert.equal(fetchCalls.length, 0)

  const legacyString = await api.listSkills('sess-legacy')
  assert.equal(legacyString[1].description, 'session:sess-legacy')
  assert.equal(fetchCalls.length, 0)

  const fallback = await api.listSkills({ sessionId: 'sess-fb' })
  assert.deepEqual(fallback, [
    { name: 'paper-plot', description: '期刊排版图', source: 'project-dsh', path: '/repo/.dsh/skills/paper-plot/SKILL.md', modelInvocable: false },
    { name: 'external-global', description: 'session:sess-fb', source: 'user-agents', path: '/Users/dev/.agents/skills/external-global/SKILL.md', modelInvocable: true },
  ])
  assert.equal(fetchCalls.length, 0)
})

test('canvasExecution.create passes custom cwd without redundant streamEvents, subagents, or materials HTTP wrappers', async () => {
  const sessionCreates = []
  const { bridge, api } = makeBridgeFixture('standard', {
    sessions: {
      list: { getSnapshot: () => ({ byId: {} }) },
      create(opts) { sessionCreates.push(structuredClone(opts)); return 'sess-cwd-1' },
      retain: () => ({ ready: Promise.resolve({}), release() {} }),
    },
  })

  await api.create({ workspaceId: 'ws-1', cwd: '/tmp/worktree-slice-1', agentPreset: 'standard' })
  assert.equal(sessionCreates[0].cwd, '/tmp/worktree-slice-1')
  assert.equal(sessionCreates[0].workspaceId, 'ws-1')

  assert.equal(api.streamEvents, undefined)
  assert.equal(api.subagents, undefined)
  assert.equal(bridge.hostApi.subagents, undefined)
  assert.equal(bridge.researchMaterials.readWorkspaceText, undefined)
  assert.equal(bridge.researchMaterials.openWorkspacePath, undefined)
})

test('observer supports unlimited multi-turn ask_user_question answers and cancelQuestion on one session', async () => {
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
  const bridge = createHostBridge({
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
    layout: {},
  })

  const snapshots = []
  currentInteraction = makeQuestionInteraction('call-1', '第 1 轮问题？')
  const observer = await bridge.canvasExecution.observe(sessionId, s => snapshots.push(s))
  assert.equal(snapshots.at(-1).interaction.answerable, true)
  await observer.answerQuestion(`question:${sessionId}:call-1`, 'call-1', [{ id: 'q-call-1', selected: ['A'] }])

  currentInteraction = makeQuestionInteraction('call-2', '第 2 轮问题？')
  for (const fn of statusListeners) fn()
  assert.equal(snapshots.at(-1).interaction.answerable, true)
  await observer.answerQuestion(`question:${sessionId}:call-2`, 'call-2', [{ id: 'q-call-2', selected: ['B'] }])

  currentInteraction = makeQuestionInteraction('call-3', '第 3 轮问题？')
  for (const fn of statusListeners) fn()
  assert.equal(snapshots.at(-1).interaction.answerable, true)
  await observer.cancelQuestion(`question:${sessionId}:call-3`, 'call-3')

  assert.equal(answered.length, 2)
  assert.equal(cancelledCount, 1)
  observer.release()
})

test('listPresets localizes built-in presets, getModelCatalog forwards reasoning metadata, and selectPreset unlocks submit', async () => {
  const selectModelCalls = []
  const selectPresetCalls = []
  let allowSwitch = true
  const sessionId = 'session-effort-1'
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
    async select(sid, presetId) {
      selectPresetCalls.push([sid, presetId])
      if (!allowSwitch) return { ok: false, error: { code: 'agent-preset/locked', message: 'This session has already started' } }
      return { ok: true, value: presetId }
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
              models: [{
                id: 'deepseek-reasoner',
                name: 'DeepSeek R1',
                description: 'Reasoning model',
                reasoning: {
                  efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High', description: 'Deep think' }],
                  defaultEffort: 'high',
                },
              }],
            },
            {
              id: 'openai',
              name: 'OpenAI',
              models: [{ id: 'gpt-4o', name: 'GPT-4o', description: 'Fast chat model' }],
            },
          ],
          default: { provider: 'deepseek', model: 'deepseek-reasoner', reasoningEffort: 'high' },
        },
      }
    },
    async selectModel(payload) {
      selectModelCalls.push(structuredClone(payload))
      return { ok: true }
    },
  }
  const session = {
    projections: { faceOf: () => ({ getSnapshot: () => 'standard' }) },
    getSnapshot: () => ({ openState: 'ready', running: false, removed: false }),
    subscribe: () => () => {},
    beginSubmission: () => ({ requestId: 'req-effort-1', abandon() {} }),
    prompt: async () => ({ ok: true }),
  }
  const bridge = createHostBridge({
    sessions: {
      list: { getSnapshot: () => ({ byId: { [sessionId]: { id: sessionId } } }) },
      create: () => sessionId,
      retain: () => ({ ready: Promise.resolve({ session, eventSource: { getSnapshot: () => ({ entries: [] }), subscribe: () => () => {} } }), release() {} }),
    },
    uiSession: { sessionStatus: { getSnapshot: () => new Map(), subscribe: () => () => {} } },
    layout: {},
    getRemotePresets: () => remotePresets,
    getRemoteSession: () => remoteSession,
  })
  const api = bridge.canvasExecution

  const presets = await api.listPresets()
  assert.deepEqual(presets.map(p => [p.id, p.name]), [
    ['standard', '标准模式'],
    ['ptc', 'PTC 模式'],
    ['minimal', '极简模式'],
    ['cordis', '创造模式'],
    ['scientific', '科研证据模式'],
  ])
  assert.equal(presets[4].description, '带证据校验的科研模式')

  const catalog = await api.getModelCatalog()
  assert.deepEqual(catalog.default, { provider: 'deepseek', model: 'deepseek-reasoner', reasoningEffort: 'high' })
  assert.deepEqual(catalog.defaultSelection, catalog.default)
  assert.equal(catalog.models[0].id, 'deepseek::deepseek-reasoner')
  assert.deepEqual(catalog.models[0].efforts, ['low', 'high'])
  assert.equal(catalog.models[1].reasoning, undefined)
  assert.deepEqual(await api.listModels(), catalog.models)

  const observer = await api.observe(sessionId, () => {})
  await observer.submit('q1', async () => {}, undefined, [], { model: 'deepseek::deepseek-reasoner', reasoningEffort: 'low', skipPresetCheck: true })
  assert.deepEqual(selectModelCalls.at(-1), { sessionId, provider: 'deepseek', model: 'deepseek-reasoner', reasoningEffort: 'low' })

  await observer.submit('q2', async () => {}, undefined, [], { model: 'harness/agent/openai/gpt-4o', reasoningEffort: 'medium', skipPresetCheck: true })
  assert.deepEqual(selectModelCalls.at(-1), { sessionId, provider: 'openai', model: 'gpt-4o', reasoningEffort: 'medium' })

  await observer.submit('q3', async () => {}, undefined, [], { model: 'harness/agent', reasoningEffort: 'low', skipPresetCheck: true })
  assert.deepEqual(selectModelCalls.at(-1), { sessionId, provider: 'deepseek', model: 'deepseek-reasoner', reasoningEffort: 'low' })

  await observer.submit('q4', async () => {}, undefined, [], { reasoningEffort: 'high', skipPresetCheck: true })
  assert.deepEqual(selectModelCalls.at(-1), { sessionId, provider: 'deepseek', model: 'deepseek-reasoner', reasoningEffort: 'high' })

  const countBefore = selectModelCalls.length
  await observer.submit('q5', async () => {}, undefined, [], { model: 'harness/agent', skipPresetCheck: true })
  assert.equal(selectModelCalls.length, countBefore)

  // selectPreset contract
  await assert.rejects(() => observer.submit('hello', async () => {}, undefined, [], { agentPreset: 'neutral-lab-mode' }), /无法确认目标 Agent preset/)
  const switched = await api.selectPreset(sessionId, 'neutral-lab-mode')
  assert.deepEqual(switched, { ok: true, preset: 'neutral-lab-mode' })
  assert.deepEqual(selectPresetCalls, [[sessionId, 'neutral-lab-mode']])
  assert.equal((await observer.submit('hello', async () => {}, undefined, [], { agentPreset: 'neutral-lab-mode' })).accepted, true)

  allowSwitch = false
  assert.equal((await api.selectPreset(sessionId, 'other-mode')).ok, false)
  await assert.rejects(() => observer.submit('hello again', async () => {}, undefined, [], { agentPreset: 'other-mode' }), /无法确认目标 Agent preset/)
  observer.release()
})

test('researchMaterials workspace lifecycle & openWorkspacePreservingPanel keeps native-workbench active', async () => {
  const opened = []
  const createdCalls = []
  const listeners = new Set()
  let items = []
  let activePanelId = WORKBENCH_PANEL_ID
  const selectedPanels = []

  const bridge = createHostBridge({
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
      openWorkspace: async (id) => {
        opened.push(id)
        await Promise.resolve()
        activePanelId = null
        selectedPanels.push(null)
      },
    },
    layout: {
      panelInfo: { getSnapshot: () => ({ activePanelId }) },
      selectPanel: (id) => {
        selectedPanels.push(id)
        activePanelId = id
      },
    },
  })

  const rm = bridge.researchMaterials
  assert.deepEqual(rm.getWorkspacesState(), { phase: 'ready', items: [], defaultWorkspaceId: null })
  assert.equal(rm.getDefaultWorkspaceId(), null)
  assert.equal(await rm.pickDirectory(), '/tmp/phytory-picked')
  let notified = 0
  const unsub = rm.subscribeWorkspaces(() => { notified += 1 })
  const created = await rm.createWorkspace({ path: '/tmp/phytory-default', title: 'default' })
  unsub()
  assert.equal(created.workspaceId, 'ws-created')
  assert.deepEqual(createdCalls, [{ path: '/tmp/phytory-default' }])
  assert.deepEqual(opened, ['ws-created'])
  assert.equal(notified, 1)
  assert.equal(activePanelId, WORKBENCH_PANEL_ID)
  assert.equal(selectedPanels.at(-1), WORKBENCH_PANEL_ID)
})

test('researchMaterials.addWorkspace delegates to bound directory flow, falls back to native pickDirectory -> createWorkspace, and rejects PICKER_UNAVAILABLE when absent (#326)', async () => {
  const created = []
  let flowCalls = 0
  let pickResult = '/tmp/native-picked'
  let hasPicker = true

  const bridge = createHostBridge({
    sessions: { list: { getSnapshot: () => ({ byId: {} }) } },
    uiSession: { sessionStatus: { getSnapshot: () => new Map(), subscribe: () => () => {} } },
    workspaces: {
      list: { getSnapshot: () => ({ phase: 'ready', state: 'ready', items: [] }), subscribe: () => () => {} },
      async create(payload) {
        created.push(payload)
        return { workspaceId: 'ws-native', path: payload.path, title: 'native-picked', sessionIds: [] }
      },
    },
    uiWorkspace: {
      get pickDirectory() {
        return hasPicker ? (async () => pickResult) : undefined
      },
    },
    layout: { panelInfo: { getSnapshot: () => ({ activePanelId: WORKBENCH_PANEL_ID }) }, selectPanel: () => {} },
  })

  // 1. Without bound directoryFlow: calls native pickDirectory -> createWorkspace
  const added = await bridge.researchMaterials.addWorkspace()
  assert.equal(added?.workspaceId, 'ws-native')
  assert.deepEqual(created, [{ path: '/tmp/native-picked' }])

  // 2. Cancelled native picker returns null without creating a workspace
  pickResult = null
  const cancelled = await bridge.researchMaterials.addWorkspace()
  assert.equal(cancelled, null)
  assert.equal(created.length, 1)

  // 3. Missing native picker rejects cleanly with PICKER_UNAVAILABLE
  hasPicker = false
  await assert.rejects(
    () => bridge.researchMaterials.addWorkspace(),
    (err) => err && err.code === 'PICKER_UNAVAILABLE',
  )

  // 4. Bound directory flow (e.g. sidebar-shell slot) takes precedence over pickDirectory
  const unbind = bridge.bindAddWorkspaceFlow(async () => {
    flowCalls += 1
    return { workspaceId: 'ws-flow', path: '/tmp/flow-dir', title: 'flow-dir', existed: false }
  })
  const fromFlow = await bridge.researchMaterials.addWorkspace()
  assert.equal(flowCalls, 1)
  assert.equal(fromFlow?.workspaceId, 'ws-flow')
  unbind()
  await assert.rejects(
    () => bridge.researchMaterials.addWorkspace(),
    (err) => err && err.code === 'PICKER_UNAVAILABLE',
  )
})

test('researchMaterials exposes dsh native initializeDefault and defaultWorkspaceId across snapshot, cache, fallback, and deletion (#295)', async () => {
  const listeners = new Set()
  let items = []
  let snapshotDefaultId
  let initCalls = 0
  let resolveInit
  let nextInitResult = null

  const bridge = createHostBridge({
    sessions: { list: { getSnapshot: () => ({ byId: {} }) } },
    uiSession: { sessionStatus: { getSnapshot: () => new Map(), subscribe: () => () => {} } },
    workspaces: {
      list: {
        getSnapshot: () => ({
          phase: 'ready',
          state: 'idle',
          items,
          ...(snapshotDefaultId !== undefined ? { defaultWorkspaceId: snapshotDefaultId } : {}),
        }),
        subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn) },
      },
      async initializeDefault() {
        initCalls += 1
        if (resolveInit) {
          return await new Promise(resolve => {
            const done = resolveInit
            resolveInit = null
            done(resolve)
          })
        }
        return nextInitResult
      },
    },
  })

  const rm = bridge.researchMaterials
  let notifyCount = 0
  const unsub = rm.subscribeWorkspaces(() => { notifyCount += 1 })

  // 1. Empty registry -> defaultWorkspaceId is null until initializeDefault creates default-workspace
  assert.equal(rm.getDefaultWorkspaceId(), null)
  assert.deepEqual(rm.getWorkspacesState(), { phase: 'ready', items: [], defaultWorkspaceId: null })

  // 2. Concurrent initializeDefault calls deduplicate and update defaultWorkspaceId
  let releasePending = null
  resolveInit = (resolve) => {
    releasePending = () => {
      const ws = {
        workspaceId: 'ws-native-default',
        path: '/Users/demo/Documents/deepseek-harness/default-workspace',
        title: 'default-workspace',
        sessionIds: [],
      }
      items = [ws]
      resolve(ws)
    }
  }
  const p1 = rm.initializeDefault()
  const p2 = rm.initializeDefault()
  assert.equal(initCalls, 1)
  releasePending()
  const [res1, res2] = await Promise.all([p1, p2])
  assert.equal(res1?.workspaceId, 'ws-native-default')
  assert.equal(res2?.workspaceId, 'ws-native-default')
  assert.equal(rm.getDefaultWorkspaceId(), 'ws-native-default')
  assert.equal(rm.getWorkspacesState().defaultWorkspaceId, 'ws-native-default')
  assert.ok(notifyCount >= 1)

  // 3. Even if default-workspace is renamed by user, cached native defaultWorkspaceId still resolves it
  items = [{
    workspaceId: 'ws-native-default',
    path: '/Users/demo/Documents/deepseek-harness/default-workspace',
    title: '我的研究目录',
    sessionIds: [],
  }]
  assert.equal(rm.getDefaultWorkspaceId(), 'ws-native-default')

  // 4. If the default workspace registration is removed from items, defaultWorkspaceId becomes null (never stale)
  items = [{ workspaceId: 'ws-external', path: '/Users/demo/repo', title: 'repo', sessionIds: [] }]
  assert.equal(rm.getDefaultWorkspaceId(), null)
  assert.equal(rm.getWorkspacesState().defaultWorkspaceId, null)

  // 5. Snapshot-provided defaultWorkspaceId takes effect when present in items
  snapshotDefaultId = 'ws-external'
  assert.equal(rm.getDefaultWorkspaceId(), 'ws-external')

  // 6. When initializeDefault returns undefined (ineligible), bridge returns null without throwing
  snapshotDefaultId = undefined
  nextInitResult = undefined
  assert.equal(await rm.initializeDefault(), null)

  // 7. Fallback to remote.workspace.initializeDefault when workspaces.initializeDefault is absent
  let remoteInitCalls = 0
  const remoteBridge = createHostBridge({
    workspaces: {
      list: {
        getSnapshot: () => ({
          phase: 'ready',
          state: 'idle',
          items: [{ workspaceId: 'ws-remote-def', path: '/tmp/default-workspace', title: 'default-workspace', sessionIds: [] }],
        }),
        subscribe: () => () => {},
      },
    },
    getRemoteWorkspace: () => ({
      initializeDefault: async () => {
        remoteInitCalls += 1
        return {
          ok: true,
          value: {
            workspace: {
              workspaceId: 'ws-remote-def',
              path: '/tmp/default-workspace',
              title: 'default-workspace',
              sessionIds: [],
            },
          },
        }
      },
    }),
  })
  assert.equal(remoteBridge.researchMaterials.getDefaultWorkspaceId(), 'ws-remote-def')
  const remoteWs = await remoteBridge.researchMaterials.initializeDefault()
  assert.equal(remoteInitCalls, 1)
  assert.equal(remoteWs?.workspaceId, 'ws-remote-def')

  unsub()
})

// ---------------------------------------------------------------------------
// 2. Host Shell Stylesheet token & parity checks (client-src/client.css)
// ---------------------------------------------------------------------------

test('extracted client-src/client.css enforces 3-theme Botanical token parity, zero stray sidebar hexes, and motion allowlist', () => {
  const parseCssRules = (cssText) => {
    const cleaned = cssText.replace(/\/\*[\s\S]*?\*\//g, '')
    const rules = []

    const parseBlock = (src) => {
      let i = 0
      const len = src.length
      while (i < len) {
        while (i < len && /\s/.test(src[i])) i += 1
        if (i >= len) break
        const headerStart = i
        while (i < len && src[i] !== '{' && src[i] !== '}') i += 1
        if (i >= len || src[i] === '}') {
          i += 1
          continue
        }
        const header = src.slice(headerStart, i).trim()
        i += 1
        const bodyStart = i
        let depth = 1
        let quote = null
        while (i < len && depth > 0) {
          const ch = src[i]
          if (quote) {
            if (ch === '\\') i += 1
            else if (ch === quote) quote = null
          } else if (ch === '"' || ch === "'") {
            quote = ch
          } else if (ch === '{') {
            depth += 1
          } else if (ch === '}') {
            depth -= 1
          }
          i += 1
        }
        const body = src.slice(bodyStart, i - 1)
        if (!header) continue
        if (header.startsWith('@')) {
          if (/^@(?:media|supports|layer)\b/i.test(header)) {
            parseBlock(body)
          }
          continue
        }
        const selectors = header
          .split(',')
          .map((sel) => sel.trim().replace(/\s+/g, ' '))
          .filter(Boolean)
        rules.push({ selector: header, selectors, body })
      }
    }

    parseBlock(cleaned)
    return rules
  }

  const sameSelectorList = (rule, expected) =>
    rule.selectors.length === expected.length
    && expected.every((sel, idx) => rule.selectors[idx] === sel)

  const parseVars = (block) => {
    const map = new Map()
    for (const m of block.matchAll(/(--td-[a-z0-9-]+)\s*:\s*([^;]+)/gi)) {
      map.set(m[1], m[2].trim().toLowerCase())
    }
    return map
  }

  const allRules = parseCssRules(clientCssText)
  assert.ok(allRules.length > 40, 'stylesheet should parse into selector rule blocks')

  const isSidebarSelector = (sel) =>
    /\.dsh-td-(?:sidebar|ws|canvas-rename|association-source|chevron)\b/.test(sel)
  const isThemeRootRule = (rule) =>
    rule.selectors.every((sel) => /^(?:html|body)\[data-phytory-theme="[^"]+"\]$/.test(sel))

  const sidebarAndThemeRules = allRules.filter(
    (rule) => isThemeRootRule(rule) || rule.selectors.some(isSidebarSelector),
  )
  assert.ok(sidebarAndThemeRules.length > 20)

  for (const rule of sidebarAndThemeRules) {
    assert.equal(
      /#6b5ce7|#eeebf2|#efedf5|#66616d|#6f6878|#8b8494|#f1eee8|#e5e1da|#b42318/i.test(rule.body),
      false,
      `sidebar rule "${rule.selector}" must contain zero residual purple-tinted or legacy upstream hex values`,
    )
  }

  const lightTokenBlocks = allRules.filter((rule) =>
    sameSelectorList(rule, ['.dsh-td-sidebar', '.dsh-td-ws', '.dsh-td-floating-popover']),
  )
  assert.equal(lightTokenBlocks.length, 1, 'light --td-* tokens must be shared across sidebar, ws, and floating popover')
  const darkTokenBlocks = allRules.filter((rule) =>
    sameSelectorList(rule, [
      '[data-ds-dark-theme] .dsh-td-sidebar',
      '[data-ds-dark-theme] .dsh-td-ws',
      '[data-ds-dark-theme].dsh-td-floating-popover',
      '[data-ds-dark-theme] .dsh-td-floating-popover',
    ]),
  )
  assert.equal(darkTokenBlocks.length, 1, 'generic dark --td-* tokens must be shared across sidebar, ws, and floating popover')

  const parseHexLuminance = (hex) => {
    const clean = hex.replace('#', '')
    const [r, g, b] = [0, 2, 4].map((i) => {
      const c = parseInt(clean.slice(i, i + 2), 16) / 255
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  const contrastRatio = (fg, bg) => {
    const l1 = parseHexLuminance(fg)
    const l2 = parseHexLuminance(bg)
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
  }

  const lightVars = parseVars(lightTokenBlocks[0].body)
  const darkVars = parseVars(darkTokenBlocks[0].body)
  assert.equal(lightVars.get('--td-surface'), '#faf9f6')
  assert.equal(lightVars.get('--td-accent'), '#1f5e4b')
  assert.equal(lightVars.get('--td-on-danger'), '#ffffff')
  assert.equal(darkVars.get('--td-on-danger'), '#081016')
  assert.ok(contrastRatio(lightVars.get('--td-on-danger'), lightVars.get('--td-danger-bg')) >= 4.5)
  assert.ok(contrastRatio(lightVars.get('--td-on-danger'), lightVars.get('--td-danger')) >= 4.5)
  assert.ok(contrastRatio(darkVars.get('--td-on-danger'), darkVars.get('--td-danger-bg')) >= 4.5)
  assert.ok(contrastRatio(darkVars.get('--td-on-danger'), darkVars.get('--td-danger')) >= 4.5)
  assert.deepEqual([...lightVars.keys()].filter((name) => !darkVars.has(name)), [])

  const tokenRules = new Set([lightTokenBlocks[0], darkTokenBlocks[0]])
  const expectedOnDanger = { 'precision-dark': '#081016', 'command-dark': '#050c17' }
  for (const themeId of ['precision-dark', 'command-dark']) {
    const matches = allRules.filter((rule) =>
      sameSelectorList(rule, [
        `[data-phytory-theme="${themeId}"] .dsh-td-sidebar`,
        `[data-phytory-theme="${themeId}"] .dsh-td-ws`,
        `[data-phytory-theme="${themeId}"].dsh-td-floating-popover`,
        `[data-phytory-theme="${themeId}"] .dsh-td-floating-popover`,
      ]),
    )
    assert.equal(matches.length, 1, `sidebar stylesheet must declare shared Phytory theme tokens for ${themeId}`)
    tokenRules.add(matches[0])
    const themeVars = parseVars(matches[0].body)
    assert.equal(themeVars.get('--td-on-danger'), expectedOnDanger[themeId], `${themeId} --td-on-danger must match .stitch/DESIGN.md --color-on-status`)
    assert.ok(contrastRatio(themeVars.get('--td-on-danger'), themeVars.get('--td-danger-bg')) >= 4.5, `${themeId} danger rest contrast must be >= 4.5:1`)
    assert.ok(contrastRatio(themeVars.get('--td-on-danger'), themeVars.get('--td-danger')) >= 4.5, `${themeId} danger hover contrast must be >= 4.5:1`)
    assert.deepEqual([...lightVars.keys()].filter((name) => !themeVars.has(name)), [])
  }

  // Ensure .dsh-td-floating-popover does not duplicate --td-* token blocks outside the 4 shared theme blocks
  const duplicatePopoverTokenBlocks = allRules.filter((rule) =>
    !tokenRules.has(rule)
    && rule.selectors.some((sel) => sel.includes('.dsh-td-floating-popover'))
    && /--td-[a-z0-9-]+\s*:/i.test(rule.body),
  )
  assert.deepEqual(duplicatePopoverTokenBlocks.map((r) => r.selector), [], 'floating popover must not duplicate --td-* token blocks')

  // Confirm button must use valid longhand font declarations instead of illegal `font: 500 13px/1 inherit`
  const confirmBtnRule = allRules.find((rule) => sameSelectorList(rule, ['.dsh-td-confirm-btn']))
  assert.ok(confirmBtnRule, '.dsh-td-confirm-btn rule must exist')
  assert.equal(/\bfont\s*:\s*[^;]*\binherit\b/i.test(confirmBtnRule.body), false, '.dsh-td-confirm-btn must not use illegal font shorthand with inherit')
  assert.match(confirmBtnRule.body, /font-family\s*:\s*inherit/i)
  assert.match(confirmBtnRule.body, /font-size\s*:\s*13px/i)
  assert.match(confirmBtnRule.body, /font-weight\s*:\s*500/i)
  assert.match(confirmBtnRule.body, /line-height\s*:\s*1\b/i)

  const sidebarComponentRules = sidebarAndThemeRules.filter(
    (rule) => !tokenRules.has(rule) && !isThemeRootRule(rule),
  )
  assert.ok(sidebarComponentRules.length > 15)
  for (const rule of sidebarComponentRules) {
    assert.deepEqual(
      rule.body.match(/#[0-9a-f]{3,8}\b/gi) ?? [],
      [],
      `sidebar component rule "${rule.selector}" must use --td-* tokens instead of raw hex literals`,
    )
  }

  const allowedTransitionProps = new Set(['transform', 'opacity', 'background-color', 'border-color', 'none'])
  let transitionDeclCount = 0
  for (const rule of allRules) {
    for (const [, rawValue] of rule.body.matchAll(/transition\s*:\s*([^;}]+)/gi)) {
      transitionDeclCount += 1
      const cleaned = rawValue.replace(/\([^)]*\)/g, '')
      for (const clause of cleaned.split(',')) {
        const prop = clause.trim().split(/\s+/)[0]?.replace(/!important$/i, '').toLowerCase()
        if (prop) assert.ok(allowedTransitionProps.has(prop), `disallowed transition property: ${prop}`)
      }
    }
  }
  assert.ok(transitionDeclCount > 0)
})

// ---------------------------------------------------------------------------
// 7. Single compiled-bundle smoke test + deterministic freshness verification
// ---------------------------------------------------------------------------

test('compiled workbench/dsh/client.js matches client-src deterministically and registers dsh-thoughtdag cleanly', async t => {
  const [buildA, buildB] = await Promise.all([compileDshClientBundle(), compileDshClientBundle()])
  assert.equal(buildA.sha256, buildB.sha256, 'esbuild output must be byte-for-byte deterministic across runs')
  assert.equal(buildA.code, buildB.code)

  const freshness = await checkDshClientBundle()
  assert.equal(freshness.ok, true, `workbench/dsh/client.js drifted (${freshness.reason}); run npm --prefix workbench run build:client`)

  // Negative freshness check: drifted checked-in client.js must fail closed
  const driftRoot = await mkdtemp(join(tmpdir(), 'phytory-dsh-client-drift-'))
  t.after(() => rm(driftRoot, { recursive: true, force: true }))
  await cp(fileURLToPath(new URL('./client-src', import.meta.url)), join(driftRoot, 'dsh', 'client-src'), { recursive: true })
  await writeFile(join(driftRoot, 'dsh', 'client.js'), '// stale bundle\n', 'utf8')
  const drifted = await checkDshClientBundle({ workbenchDir: driftRoot })
  assert.equal(drifted.ok, false)
  assert.equal(drifted.reason, 'drifted')

  const registrations = []
  const styles = new Map()
  const cleanups = []
  const sandboxWindow = {
    __ModuleLoader__: {
      load(spec) {
        registrations.push(spec)
      },
    },
    setTimeout() { return 1 },
    clearTimeout() {},
    addEventListener() {},
    removeEventListener() {},
  }
  const sandboxDoc = {
    title: 'DeepSeek Harness',
    head: {
      querySelector(sel) {
        const m = /^style\[data-plugin-css="([^"]+)"\]$/.exec(sel)
        return m ? (styles.get(m[1]) ?? null) : null
      },
      querySelectorAll() { return [] },
      append(el) {
        const id = el.attrs?.['data-plugin-css']
        if (id) styles.set(id, el)
      },
    },
    createElement(tag) {
      return {
        tag,
        attrs: {},
        textContent: '',
        setAttribute(k, v) { this.attrs[k] = String(v) },
        getAttribute(k) { return this.attrs[k] ?? null },
      }
    },
  }
  const sandbox = {
    window: sandboxWindow,
    document: sandboxDoc,
    localStorage: { getItem: () => null, setItem() {} },
    location: { search: '?tdPanel=off', protocol: 'http:', origin: 'http://127.0.0.1:3080' },
    URLSearchParams,
    URL,
    AbortSignal,
    AbortController,
    performance: { now: () => 0 },
    console: { warn() {}, info() {}, error() {} },
    fetch: async () => ({ ok: true, status: 200, async json() { return { extensions: [] } } }),
    setTimeout: sandboxWindow.setTimeout,
    clearTimeout: sandboxWindow.clearTimeout,
  }
  sandbox.globalThis = sandbox

  const sandboxKeys = Object.keys(sandbox)
  const runCompiledBundle = new Function(...sandboxKeys, compiledBundleSource)
  runCompiledBundle(...sandboxKeys.map((key) => sandbox[key]))

  assert.equal(registrations.length, 1)
  assert.equal(registrations[0].id, 'dsh-thoughtdag')
  const requiredModules = []
  const plugin = registrations[0].factory((name) => {
    requiredModules.push(name)
    if (name === 'react') return { createElement() {} }
    if (name === 'react-dom') return { createPortal(node) { return node } }
    assert.fail(`unexpected module require: ${name}`)
  })
  assert.deepEqual(requiredModules, ['react', 'react-dom'])
  assert.deepEqual([...plugin.inject], [...DSH_THOUGHTDAG_INJECT])

  const registeredSlots = []
  plugin.apply({
    sessions: { list: { getSnapshot: () => ({ byId: {} }) } },
    uiSession: { sessionStatus: { getSnapshot: () => new Map(), subscribe: () => () => {} } },
    workspaces: { list: { getSnapshot: () => ({ phase: 'ready', state: 'ready', items: [] }) } },
    uiWorkspace: {},
    slots: {
      inject(_name, fn) { cleanups.push(fn()) },
      register(opts) {
        if (opts.name === 'sidebar.workspaces' && opts.children?.['sidebar.workspaces.directoryFlow']) {
          throw new Error('slot "sidebar.workspaces.directoryFlow" is already declared by upstream client-ui-workspace')
        }
        registeredSlots.push(opts.name)
        return () => {}
      },
    },
    layout: {},
    locale: { register: () => () => {}, bind: () => k => k },
    remote: { session: {} },
    effect(fn) { cleanups.push(fn()) },
  })
  assert.ok(styles.has(HOST_SHELL_CSS_ID), 'compiled bundle must inject extracted client.css')
  assert.ok(styles.get(HOST_SHELL_CSS_ID).textContent.includes('dialog.dsh-td-mc-dialog'))
  assert.ok(styles.get(HOST_SHELL_CSS_ID).textContent.includes('.dsh-td-floating-popover'))
  assert.ok(styles.get(HOST_SHELL_CSS_ID).textContent.includes('.dsh-td-brand-mark-dark'))
  assert.ok(styles.get(HOST_SHELL_CSS_ID).textContent.includes(PHYTORY_THEME_KEY) === false)
  assert.equal(sandboxDoc.title, 'Phytory 禾络')
  assert.ok(registeredSlots.includes('main'))
  assert.ok(registeredSlots.includes('sidebar'))
  assert.ok(registeredSlots.includes('sidebar.workspaces'))
  assert.ok(registeredSlots.includes('settings.launcher'))
  assert.ok(registeredSlots.includes('settings.onboarding'))
  assert.equal(typeof sandboxWindow.__dshThoughtDagHost?.canvasExecution?.observe, 'function')
  assert.equal(typeof sandboxWindow.__dshThoughtDagHost?.researchMaterials?.listWorkspaces, 'function')
  assert.equal(typeof sandboxWindow.__dshThoughtDagHost?.openModelConnection, 'function')
  assert.equal(typeof sandboxWindow.__dshThoughtDagHost?.openDshSettings, 'function')
  assert.equal(typeof sandboxWindow.__dshThoughtDagHost?.getModelConnectionSummary, 'function')

  for (const cleanup of cleanups.reverse()) cleanup?.()
  assert.equal(sandboxDoc.title, 'DeepSeek Harness')
})

test('validateClientCssSyntax accepts client.css and rejects malformed CSS in build_dsh_client', async t => {
  const okResult = validateClientCssSyntax(clientCssText, 'client.css')
  assert.ok(okResult && okResult.code && okResult.code.length > 0)

  for (const [label, badCss] of [
    ['invalid selector combinator', '.dsh-broken >>> { color: red; }\n'],
    ['stray closing brace', '.dsh-broken { color: red; } }\n'],
    ['malformed @media query', '@media (max-width: ) { .dsh-broken { color: red; } }\n'],
  ]) {
    assert.throws(
      () => validateClientCssSyntax(badCss, 'bad.css'),
      /\[build-dsh-client\] CSS syntax (?:error|warning) in bad\.css/,
      `validateClientCssSyntax must reject ${label}`,
    )
  }

  const badRoot = await mkdtemp(join(tmpdir(), 'phytory-dsh-client-badcss-'))
  t.after(() => rm(badRoot, { recursive: true, force: true }))
  await cp(fileURLToPath(new URL('./client-src', import.meta.url)), join(badRoot, 'dsh', 'client-src'), { recursive: true })
  await writeFile(join(badRoot, 'dsh', 'client-src', 'client.css'), '.dsh-broken >>> { color: red; }\n', 'utf8')
  await assert.rejects(
    () => compileDshClientBundle({ workbenchDir: badRoot }),
    /\[build-dsh-client\] CSS syntax error/,
    'compileDshClientBundle must fail closed when client.css has syntax errors',
  )
})

test('entry.mjs mounts desktop menu controller persistently and wires openWorkbench/toggleSidebar/createSessionInScope', async () => {
  const { createDshThoughtDagPlugin } = await import('./client-src/entry.mjs')
  const selectedPanels = []
  let activePanelId = 'dsh-settings'
  let toggleSidebarCalls = 0
  const createdSessions = []
  let startedAdapter = null
  let disposed = false
  const openedSessions = []

  const plugin = createDshThoughtDagPlugin(
    (name) => {
      if (name === 'react') return { createElement() {} }
      if (name === 'react-dom') return { createPortal(node) { return node } }
      throw new Error(`unexpected require: ${name}`)
    },
    {
      win: { setTimeout() { return 1 }, clearTimeout() {}, addEventListener() {}, removeEventListener() {} },
      doc: { title: 'DeepSeek Harness', head: { querySelector: () => null, querySelectorAll: () => [], append() {} }, createElement: () => ({ setAttribute() {}, getAttribute: () => null }) },
      storage: { getItem: () => null, setItem() {} },
      loc: { search: '?tdPanel=off', protocol: 'phytory-app:', origin: 'phytory-app://app' },
      importWorkbench: async () => ({
        sidebarBridge: {
          openSessionMode: (sessionId, options) => openedSessions.push({ sessionId, options }),
        },
        startDesktopMenuController: (adapter) => {
          startedAdapter = adapter
          return () => { disposed = true }
        },
      }),
    },
  )

  const cleanups = []
  plugin.apply({
    sessions: {
      list: { getSnapshot: () => ({ byId: {} }) },
      create: async (opts) => {
        createdSessions.push(opts)
        return { sessionId: 'sess-created-1' }
      },
    },
    uiSession: { sessionStatus: { getSnapshot: () => new Map(), subscribe: () => () => {} } },
    workspaces: {
      list: {
        getSnapshot: () => ({
          phase: 'ready',
          state: 'ready',
          items: [{ workspaceId: 'ws-1', path: '/tmp/ws-1', title: 'Lab 1', sessionIds: [] }],
        }),
      },
    },
    uiWorkspace: {},
    slots: {
      inject(_name, fn) { cleanups.push(fn()) },
      register() { return () => {} },
    },
    layout: {
      panelInfo: { getSnapshot: () => ({ activePanelId }) },
      selectPanel: (panelId) => {
        activePanelId = panelId
        selectedPanels.push(panelId)
      },
      toggleSidebar: () => { toggleSidebarCalls += 1 },
    },
    locale: { register: () => () => {}, bind: () => (k) => k },
    remote: { session: {} },
    effect(fn) { cleanups.push(fn()) },
  })

  // Wait for importWorkbench promise microtask to settle
  await new Promise((resolve) => setTimeout(resolve, 10))

  assert.ok(startedAdapter, 'expected entry.mjs to start desktop menu controller even while workbench panel is unmounted')
  assert.equal(startedAdapter.isWorkbenchPanelActive(), false)
  startedAdapter.openWorkbench()
  assert.deepEqual(selectedPanels, [WORKBENCH_PANEL_ID])
  assert.equal(startedAdapter.isWorkbenchPanelActive(), true)

  startedAdapter.toggleSidebar()
  assert.equal(toggleSidebarCalls, 1)

  const sid = await startedAdapter.createSessionInScope({ workspaceId: 'ws-1' })
  assert.equal(sid, 'sess-created-1')
  assert.deepEqual(createdSessions, [{ workspaceId: 'ws-1', cwd: '/tmp/ws-1' }])
  assert.deepEqual(openedSessions, [{ sessionId: 'sess-created-1', options: { workspaceId: 'ws-1', createNew: false } }])

  for (const cleanup of cleanups.reverse()) cleanup?.()
  assert.equal(disposed, true)
})

test('createHostBridge locale synchronization: getLocale, setLocale, deduplicated subscribeLocale, and graceful no-op without LocaleRuntime (#285)', () => {
  // 1. Without a host LocaleRuntime, all methods degrade cleanly without throwing
  const bare = createHostBridge({})
  assert.equal(bare.hostApi.getLocale(), null)
  assert.equal(bare.hostApi.setLocale('en'), false)
  const offBare = bare.hostApi.subscribeLocale(() => {
    throw new Error('must not fire without locale runtime')
  })
  assert.equal(typeof offBare, 'function')
  offBare()

  // 2. With a real-shaped LocaleRuntime + ctx.on('locale/change'), setLocale propagates and notifications deduplicate
  let active = 'zh'
  const changeListeners = new Set()
  const subscribeListeners = new Set()
  const setCalls = []
  const localeRuntime = {
    getLocale: () => ({ active, locales: [{ id: 'zh' }, { id: 'en' }], revision: 1 }),
    getSnapshot: () => ({ active, locales: [{ id: 'zh' }, { id: 'en' }], revision: 1 }),
    setLocale: (id) => {
      setCalls.push(id)
      if (id !== active) {
        active = id
        const snap = { active, locales: [{ id: 'zh' }, { id: 'en' }], revision: 2 }
        for (const fn of changeListeners) fn(snap)
        for (const fn of subscribeListeners) fn()
      }
    },
    subscribe: (fn) => {
      subscribeListeners.add(fn)
      return () => subscribeListeners.delete(fn)
    },
  }
  const bridge = createHostBridge({
    locale: localeRuntime,
    onLocaleChange: (fn) => {
      changeListeners.add(fn)
      return () => changeListeners.delete(fn)
    },
  })

  const observed = []
  const off = bridge.hostApi.subscribeLocale((next) => observed.push(next))
  assert.equal(bridge.hostApi.getLocale(), 'zh')

  // Dictionary registration bumps subscribeListeners without changing active locale -> ignored
  for (const fn of subscribeListeners) fn()
  assert.deepEqual(observed, [])

  // Switching to en fires exactly once even though both locale/change and locale.subscribe fire
  assert.equal(bridge.hostApi.setLocale('en'), true)
  assert.deepEqual(setCalls, ['en'])
  assert.equal(bridge.hostApi.getLocale(), 'en')
  assert.deepEqual(observed, ['en'])

  // Switching back to zh via host event updates subscriber once
  localeRuntime.setLocale('zh')
  assert.deepEqual(observed, ['en', 'zh'])

  // Invalid locale values are rejected cleanly
  assert.equal(bridge.hostApi.setLocale('fr'), false)
  assert.equal(bridge.hostApi.setLocale(''), false)

  off()
  localeRuntime.setLocale('en')
  assert.deepEqual(observed, ['en', 'zh'], 'unsubscribed listener must not receive further updates')
})

test('dsh 0.3.0 dual-contract: remote.models.catalog() preference & 0.2.1 remote.session.modelCatalog() fallback (#292)', async () => {
  assert.equal(DSH_THOUGHTDAG_INJECT.includes('remote.models'), false, 'remote.models must not block 0.2.1 startup')
  assert.equal(DSH_THOUGHTDAG_INJECT.includes('uiSession.sessionStatus'), false, 'uiSession.sessionStatus must not block 0.2.1 startup')

  const calls = []
  const selectModelCalls = []
  const sessionId = 'session-dual-model-1'
  const session = {
    projections: { faceOf: () => ({ getSnapshot: () => 'standard' }) },
    getSnapshot: () => ({ openState: 'ready', running: false, removed: false }),
    subscribe: () => () => {},
    beginSubmission: () => ({ requestId: 'req-dual-1', abandon() {} }),
    prompt: async () => ({ ok: true }),
  }

  let remoteModels = {
    async catalog() {
      calls.push('remote.models.catalog')
      return {
        ok: true,
        value: {
          groups: [{ id: 'deepseek', name: 'DeepSeek', models: [{ id: 'deepseek-r1', name: 'R1' }] }],
          default: { provider: 'deepseek', model: 'deepseek-r1', reasoningEffort: 'high' },
        },
      }
    },
  }
  const remoteSession = {
    async modelCatalog() {
      calls.push('remote.session.modelCatalog')
      return {
        ok: true,
        value: {
          groups: [{ id: 'legacy', name: 'Legacy', models: [{ id: 'legacy-m1', name: 'Legacy M1' }] }],
          default: { provider: 'legacy', model: 'legacy-m1' },
        },
      }
    },
    async selectModel(payload) {
      selectModelCalls.push(structuredClone(payload))
      return { ok: true }
    },
  }

  const bridge = createHostBridge({
    sessions: {
      list: { getSnapshot: () => ({ byId: { [sessionId]: { id: sessionId } } }) },
      retain: () => ({ ready: Promise.resolve({ session, eventSource: { getSnapshot: () => ({ entries: [] }), subscribe: () => () => {} } }), release() {} }),
    },
    uiSession: {},
    layout: {},
    getRemoteModels: () => remoteModels,
    getRemoteSession: () => remoteSession,
  })

  // 1) dsh 0.3.0: prefers remote.models.catalog() over remote.session.modelCatalog()
  const cat30 = await bridge.canvasExecution.getModelCatalog()
  assert.deepEqual(cat30.default, { provider: 'deepseek', model: 'deepseek-r1', reasoningEffort: 'high' })
  const observer = await bridge.canvasExecution.observe(sessionId, () => {})
  await observer.submit('hi', async () => {}, undefined, [], { model: 'harness/agent', reasoningEffort: 'low', skipPresetCheck: true })
  assert.deepEqual(selectModelCalls[0], { sessionId, provider: 'deepseek', model: 'deepseek-r1', reasoningEffort: 'low' })
  assert.deepEqual(calls, ['remote.models.catalog', 'remote.models.catalog'])

  // 2) dsh 0.2.1 fallback: remote.models absent -> falls back to remote.session.modelCatalog()
  remoteModels = null
  const cat21 = await bridge.canvasExecution.getModelCatalog()
  assert.deepEqual(cat21.default, { provider: 'legacy', model: 'legacy-m1' })
  await observer.submit('hi legacy', async () => {}, undefined, [], { reasoningEffort: 'medium', skipPresetCheck: true })
  assert.deepEqual(selectModelCalls[1], { sessionId, provider: 'legacy', model: 'legacy-m1', reasoningEffort: 'medium' })
  assert.deepEqual(calls, [
    'remote.models.catalog',
    'remote.models.catalog',
    'remote.session.modelCatalog',
    'remote.session.modelCatalog',
  ])
  observer.release()
})

test('entry.mjs non-blocking dual-contract for split uiSession.sessionStatus & remote.models: async mount, zero duplicate subscriptions, zero missed snapshots, dispose & rebind (#292)', async () => {
  const { createDshThoughtDagPlugin } = await import('./client-src/entry.mjs')
  const sessionId = 'sess-status-split-1'
  const injectWaiters = new Map()
  const cleanups = []
  const win = { setTimeout() { return 1 }, clearTimeout() {}, addEventListener() {}, removeEventListener() {} }

  const session = {
    getSnapshot: () => ({ openState: 'ready', running: true, removed: false }),
    subscribe: () => () => {},
  }

  // Strict Cordis-like uiSession in dsh 0.3.0: accessing uninjected .sessionStatus throws
  const strictUiSession = new Proxy({}, {
    get(_target, prop) {
      if (prop === 'sessionStatus') throw new Error('cannot get property "uiSession.sessionStatus" without inject')
      return undefined
    },
  })

  const plugin = createDshThoughtDagPlugin(
    (name) => {
      if (name === 'react') return { createElement() {} }
      if (name === 'react-dom') return { createPortal(node) { return node } }
      throw new Error(`unexpected require: ${name}`)
    },
    {
      win,
      doc: { title: 'DeepSeek Harness', head: { querySelector: () => null, querySelectorAll: () => [], append() {} }, createElement: () => ({ setAttribute() {}, getAttribute: () => null }) },
      storage: { getItem: () => null, setItem() {} },
      loc: { search: '?tdPanel=off', protocol: 'http:', origin: 'http://127.0.0.1:3080' },
      importWorkbench: () => new Promise(() => {}),
    },
  )

  plugin.apply({
    sessions: {
      list: { getSnapshot: () => ({ byId: { [sessionId]: { id: sessionId } } }) },
      retain: () => ({
        ready: Promise.resolve({
          session,
          eventSource: { getSnapshot: () => ({ entries: [] }), subscribe: () => () => {} },
        }),
        release() {},
      }),
    },
    uiSession: strictUiSession,
    workspaces: { list: { getSnapshot: () => ({ phase: 'ready', state: 'ready', items: [] }) } },
    uiWorkspace: {},
    slots: {
      inject(_name, fn) { cleanups.push(fn()) },
      register() { return () => {} },
    },
    layout: {},
    locale: { register: () => () => {}, bind: () => (k) => k },
    remote: { session: {} },
    effect(fn) { cleanups.push(fn()) },
    inject(deps, cb) {
      injectWaiters.set(deps.join('+'), cb)
    },
  })

  assert.ok(injectWaiters.has('remote+remote.models'), 'entry.mjs must register optional remote.models inject')
  assert.ok(injectWaiters.has('uiSession+uiSession.sessionStatus'), 'entry.mjs must register optional uiSession.sessionStatus inject')

  const host = win.__dshThoughtDagHost
  assert.ok(host, 'host bridge must mount without waiting for 0.3.0 optional services')

  // Observe BEFORE uiSession.sessionStatus is ready
  const snapshots = []
  const observer = await host.canvasExecution.observe(sessionId, (snap) => snapshots.push(snap))
  assert.equal(snapshots.length, 1)
  assert.equal(snapshots[0].interaction, null)

  // Now dsh 0.3.0 mounts uiSession.sessionStatus asynchronously with an already-pending approval!
  let subCount1 = 0
  let unsubCount1 = 0
  const listeners1 = new Set()
  const answeredDecisions = []
  const approval1 = {
    key: `approval:${sessionId}:call-1`,
    kind: 'approval',
    sessionId,
    toolName: 'bash',
    callId: 'call-1',
    reason: 'run build',
    answerable: true,
    async answer(decision) { answeredDecisions.push(decision) },
  }
  const statusSvc1 = {
    getSnapshot: () => new Map([[sessionId, { pendingInteraction: approval1 }]]),
    subscribe(fn) {
      subCount1 += 1
      listeners1.add(fn)
      return () => {
        unsubCount1 += 1
        listeners1.delete(fn)
      }
    },
  }
  let disposeStatus1 = null
  injectWaiters.get('uiSession+uiSession.sessionStatus')({
    uiSession: { sessionStatus: statusSvc1 },
    effect(fn) { disposeStatus1 = fn() },
  })

  assert.equal(subCount1, 1, 'must subscribe exactly once on async sub-service mount')
  assert.equal(snapshots.length, 2, 'must immediately publish initial snapshot from late-mounted sessionStatus')
  assert.equal(snapshots[1].interaction?.callId, 'call-1')
  assert.equal(snapshots[1].interaction?.answerable, true)
  await observer.answerApproval(approval1.key, 'call-1', 'allowed-once')
  assert.deepEqual(answeredDecisions, ['allowed-once'])

  // Re-triggering with the exact same service reference must not create duplicate subscriptions
  injectWaiters.get('uiSession+uiSession.sessionStatus')({
    uiSession: { sessionStatus: statusSvc1 },
  })
  assert.equal(subCount1, 1, 'same sessionStatus instance must not duplicate subscriptions')

  // Dispose statusSvc1 -> observer cleanly unsubscribes and clears pending interaction
  disposeStatus1?.()
  assert.equal(unsubCount1, 1)
  assert.equal(snapshots.at(-1).interaction, null)

  // Mount replacement statusSvc2 -> observer re-binds cleanly and delivers new snapshot
  let subCount2 = 0
  let unsubCount2 = 0
  const approval2 = {
    key: `approval:${sessionId}:call-2`,
    kind: 'approval',
    sessionId,
    toolName: 'edit',
    callId: 'call-2',
    reason: 'update file',
    answerable: true,
    async answer(decision) { answeredDecisions.push(decision) },
  }
  const statusSvc2 = {
    getSnapshot: () => new Map([[sessionId, { pendingInteraction: approval2 }]]),
    subscribe() {
      subCount2 += 1
      return () => { unsubCount2 += 1 }
    },
  }
  injectWaiters.get('uiSession+uiSession.sessionStatus')({
    uiSession: { sessionStatus: statusSvc2 },
  })
  assert.equal(subCount2, 1)
  assert.equal(snapshots.at(-1).interaction?.callId, 'call-2')

  // Async mount + dispose of remote.models in entry.mjs
  let disposeModels = null
  injectWaiters.get('remote+remote.models')({
    remote: {
      models: {
        catalog: async () => ({
          ok: true,
          value: {
            groups: [{ id: 'deepseek', name: 'DeepSeek', models: [{ id: 'ds-v3', name: 'V3' }] }],
            default: { provider: 'deepseek', model: 'ds-v3' },
          },
        }),
      },
    },
    effect(fn) { disposeModels = fn() },
  })
  const cat = await host.canvasExecution.getModelCatalog()
  assert.deepEqual(cat.default, { provider: 'deepseek', model: 'ds-v3' })
  disposeModels?.()
  const catAfterDispose = await host.canvasExecution.getModelCatalog()
  assert.deepEqual(catAfterDispose, { models: [], default: null, defaultSelection: null })

  observer.release()
  assert.equal(unsubCount2, 1)
  for (const cleanup of cleanups.reverse()) cleanup?.()
})

test('host-bridge recognizes cua-app-access question-form (waterfall & rpc) and standard CUA approvals, streams sessionApps, revokes grants, and never unlocks blockSystemInput (#311)', async () => {
  const cuaQuestionInteraction = {
    key: 'question:sess-cua:call-cua-1',
    kind: 'question',
    sessionId: 'sess-cua',
    toolName: null,
    callId: 'call-cua-1',
    reason: null,
    questions: [
      {
        id: 'cua-app-access',
        question: 'Allow computer use to control Zotero?',
        options: [{ label: 'Allow for this session' }, { label: 'Deny' }],
        intent: {
          kind: 'approval',
          approve: 'Allow for this session',
          reject: 'Deny',
          subject: { name: 'Zotero' },
        },
      },
    ],
    snapshot: () => ({ closed: false, state: 'open', channel: 'rpc' }),
    subscribe: () => () => {},
    async answer() {},
  }
  const classifiedQuestion = classifyCuaPendingInteraction(cuaQuestionInteraction)
  assert.deepEqual(classifiedQuestion, {
    approvalType: 'cua-app-access',
    appName: 'Zotero',
    toolName: 'cua-app-access',
  })

  const classifiedStd = classifyCuaPendingInteraction({
    kind: 'approval',
    toolName: 'cua_run_code',
    reason: 'Run click on Zotero',
    answerable: true,
  })
  assert.deepEqual(classifiedStd, {
    approvalType: 'cua-approval',
    appName: null,
    toolName: 'cua_run_code',
  })

  // Live bridge test with sessionStatus + remote.cuaAccess stream + revoke/revokeAll
  const statusMap = new Map([
    ['sess-cua', { pendingInteraction: cuaQuestionInteraction }],
  ])
  const statusListeners = new Set()
  const revoked = []
  let allowedApps = [
    { id: 'app-zotero', name: 'Zotero', executablePath: '/Applications/Zotero.app' },
    { id: 'app-excel', name: 'Excel', executablePath: '/Applications/Microsoft Excel.app' },
  ]
  const remoteCuaAccess = {
    systemInputConfiguration: async () => ({ ok: true, value: { blocked: false, writable: true } }),
    setSystemInputBlocked: async () => { throw new Error('must never be exposed or invoked') },
    applications: async () => ({
      ok: true,
      value: {
        allowedApps: [...allowedApps],
        blockedApps: [],
        persistentAvailable: true,
      },
    }),
    systemStatus: async () => ({
      ok: true,
      value: {
        platform: 'darwin',
        accessibility: true,
        screenRecording: true,
        helper: { pid: 12, name: 'DSH Computer Use' },
        parent: { pid: 11, name: 'Phytory' },
      },
    }),
    revoke: async (id) => {
      revoked.push(id)
      allowedApps = allowedApps.filter((item) => item.id !== id)
      return { ok: true, value: undefined }
    },
    openSettings: async () => ({ ok: true, value: undefined }),
    requestPermission: async () => ({ ok: true, value: { platform: 'darwin', accessibility: true, screenRecording: true, helper: { pid: 12 }, parent: { pid: 11 } } }),
    async *sessionApps(sessionId, signal) {
      yield [
        { appId: 'app-zotero', appName: 'Zotero', lastUsedAt: 1_700_000_000_500, status: 'running' },
      ]
      await new Promise((resolve) => {
        if (signal?.aborted) resolve()
        else signal?.addEventListener('abort', resolve, { once: true })
      })
    },
  }

  const f = makeBridgeFixture('standard', {
    sessions: {
      list: { getSnapshot: () => ({ byId: { 'sess-cua': { id: 'sess-cua' } } }) },
    },
    uiSession: {
      sessionStatus: {
        getSnapshot: () => statusMap,
        subscribe: (fn) => {
          statusListeners.add(fn)
          return () => statusListeners.delete(fn)
        },
      },
    },
  })

  // Direct createHostBridge with getRemoteCuaAccess
  const cuaBridge = createHostBridge({
    sessions: {
      list: { getSnapshot: () => ({ byId: { 'sess-cua': { id: 'sess-cua' } } }) },
      retain: () => ({
        ready: Promise.resolve({
          session: {
            projections: { faceOf: () => ({ getSnapshot: () => 'standard' }) },
            getSnapshot: () => ({ openState: 'ready', running: true, removed: false }),
            subscribe: () => () => {},
          },
          eventSource: { getSnapshot: () => ({ entries: [] }), subscribe: () => () => {} },
        }),
        release: () => {},
      }),
    },
    uiSession: {
      sessionStatus: {
        getSnapshot: () => statusMap,
        subscribe: (fn) => {
          statusListeners.add(fn)
          return () => statusListeners.delete(fn)
        },
      },
    },
    getRemoteCuaAccess: () => remoteCuaAccess,
    fetchImpl: async () => ({ ok: false, status: 404, async json() { return {} } }),
  })

  // 1. canvasExecution.observe marks rpc cua-app-access question as answerable with cuaApproval metadata
  const obsSnapshots = []
  const obs = await cuaBridge.canvasExecution.observe('sess-cua', (snap) => obsSnapshots.push(snap))
  assert.equal(obsSnapshots.at(-1).interaction.answerable, true)
  assert.equal(obsSnapshots.at(-1).interaction.toolName, 'cua-app-access')
  assert.deepEqual(obsSnapshots.at(-1).interaction.cuaApproval, {
    approvalType: 'cua-app-access',
    appName: 'Zotero',
    toolName: 'cua-app-access',
  })
  await obs.answerQuestion(cuaQuestionInteraction.key, cuaQuestionInteraction.callId, [
    { id: 'cua-app-access', selected: ['Allow for this session'] },
  ])
  obs.release()

  // 2. hostApi.cua never exposes setSystemInputBlocked, returns referentially stable snapshots for React 19 even with 0 subscribers, and hard-locks blockSystemInput: true
  assert.equal('setSystemInputBlocked' in cuaBridge.hostApi.cua, false)
  assert.equal(
    Object.is(cuaBridge.hostApi.cua.getSnapshot(), cuaBridge.hostApi.cua.getSnapshot()),
    true,
    'cua.getSnapshot() must remain referentially stable when cuaListeners.size === 0 (React 19 useSyncExternalStore)',
  )
  const stopWatch = cuaBridge.hostApi.cua.watchSessionApps('sess-cua')
  await cuaBridge.hostApi.cua.refresh()
  const snap = cuaBridge.hostApi.cua.getSnapshot()
  assert.equal(snap.available, true)
  assert.equal(snap.blockSystemInput, true)
  assert.equal(snap.systemInputWritable, false)
  assert.equal(snap.pendingApprovals.length, 1)
  assert.equal(snap.pendingApprovals[0].appName, 'Zotero')
  assert.equal(snap.pendingApprovals[0].approvalType, 'cua-app-access')
  assert.equal(snap.activeApps.some((a) => a.appId === 'app-zotero' && a.status === 'running'), true)
  assert.equal(snap.allowedApps.length, 2)

  // 3. Single revoke & revokeAll
  await cuaBridge.hostApi.cua.revoke('app-zotero')
  assert.deepEqual(revoked, ['app-zotero'])
  assert.equal(cuaBridge.hostApi.cua.getSnapshot().allowedApps.length, 1)

  const revokeAllRes = await cuaBridge.hostApi.cua.revokeAll()
  assert.equal(revokeAllRes.ok, true)
  assert.deepEqual(revoked, ['app-zotero', 'app-excel'])
  assert.equal(cuaBridge.hostApi.cua.getSnapshot().allowedApps.length, 0)
  stopWatch()
  assert.ok(f.bridge.hostApi.cua)
})

test('#317: entry.mjs shadows experimental-inspector floating shell.overlay badge unless ?inspector=1 is explicitly enabled', async () => {
  const { createDshThoughtDagPlugin } = await import('./client-src/entry.mjs')

  async function collectOverlayEntries(search) {
    const entries = []
    const plugin = createDshThoughtDagPlugin(
      (name) => {
        if (name === 'react') return { createElement() {} }
        if (name === 'react-dom') return { createPortal(node) { return node } }
        throw new Error(`unexpected require: ${name}`)
      },
      {
        win: { setTimeout() { return 1 }, clearTimeout() {}, addEventListener() {}, removeEventListener() {} },
        doc: { title: 'DeepSeek Harness', head: { querySelector: () => null, querySelectorAll: () => [], append() {} }, createElement: () => ({ setAttribute() {}, getAttribute: () => null }) },
        storage: { getItem: () => null, setItem() {} },
        loc: { search, protocol: 'http:', origin: 'http://127.0.0.1:4321' },
        importWorkbench: async () => ({}),
      },
    )
    plugin.apply({
      sessions: { getSnapshot: () => ({ byId: {} }), subscribe: () => () => {} },
      uiSession: {},
      uiWorkspace: {},
      workspaces: { getSnapshot: () => ({ list: [] }), subscribe: () => () => {} },
      slots: {
        inject(name, fn) { if (name === 'shell.overlay') return fn() },
        register(opts, component) {
          if (opts.name === 'shell.overlay') entries.push({ opts, component })
          return () => {}
        },
      },
      layout: { selectPanel() {}, toggleSidebar() {} },
      locale: { register: () => () => {}, bind: () => (k) => k, getSnapshot: () => ({ active: 'zh-CN' }) },
      remote: { session: {} },
      effect: (fn) => fn(),
    })
    return entries
  }

  const normalEntries = await collectOverlayEntries('?tdPanel=off')
  const shadow = normalEntries.find((e) => e.opts.id === 'experimental-inspector.launcher')
  assert.ok(shadow, 'expected shell.overlay shadow entry for experimental-inspector.launcher')
  assert.equal(shadow.opts.priority, -100)
  assert.equal(shadow.component(), null)

  const debugEntries = await collectOverlayEntries('?tdPanel=off&inspector=1')
  assert.equal(
    debugEntries.some((e) => e.opts.id === 'experimental-inspector.launcher'),
    false,
    'explicit ?inspector=1 must opt back in to the floating inspector badge',
  )
})
