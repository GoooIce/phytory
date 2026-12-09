import test from 'node:test'
import assert from 'node:assert/strict'
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  WORKBENCH_PANEL_ID,
  collectProtocolPresets,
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
import {
  PHYTORY_THEME_KEY,
  applyHostPhytoryTheme,
  computePresentationCollapseTransition,
  cwdMatchesWorkspace,
  extractArchiveActivity,
  filterSidebarProjectsAndSessions,
  formatActivityLabel,
  normalizePhytoryTheme,
  rebrandUpstreamLocaleDicts,
  resolveSessionTimeBucket,
  shouldAutoCollapseForPresentation,
} from './client-src/sidebar-shell.mjs'
import {
  DSH_THOUGHTDAG_INJECT,
  HOST_SHELL_CSS_ID,
  createDshThoughtDagPlugin,
} from './client-src/entry.mjs'
import { checkDshClientBundle, compileDshClientBundle } from '../scripts/build_dsh_client.mjs'

const clientCssText = await readFile(new URL('./client-src/client.css', import.meta.url), 'utf8')
const compiledBundleSource = await readFile(new URL('./client.js', import.meta.url), 'utf8')

// ---------------------------------------------------------------------------
// 1. Pure in-process unit tests (zero adapters, zero node:vm)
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

  assert.deepEqual(
    collectProtocolPresets([{ protocolPresets: { 'investigation.v1': 'dom-inv', blank: '  ' } }]),
    { 'investigation.v1': 'dom-inv' },
  )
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

test('sidebar-shell pure helpers: 3-theme sync, Presentation Mode transitions, workspace filtering, archive activity, locale rebrand', () => {
  assert.equal(normalizePhytoryTheme('precision-dark'), 'precision-dark')
  assert.equal(normalizePhytoryTheme('command-dark'), 'command-dark')
  assert.equal(normalizePhytoryTheme('unknown-theme'), 'archival-light')

  const attrs = { html: new Map(), body: new Map() }
  const themeCalls = []
  const fakeDoc = {
    documentElement: { setAttribute: (k, v) => attrs.html.set(k, v) },
    body: { setAttribute: (k, v) => attrs.body.set(k, v), removeAttribute: (k) => attrs.body.delete(k) },
  }
  applyHostPhytoryTheme('command-dark', {
    doc: fakeDoc,
    getThemeService: () => ({ getTheme: () => ({ active: { colorScheme: 'light' } }), setTheme: (s) => themeCalls.push(s) }),
  })
  assert.equal(attrs.html.get('data-phytory-theme'), 'command-dark')
  assert.equal(attrs.body.get('data-phytory-theme'), 'command-dark')
  assert.deepEqual(themeCalls, ['dark'])

  applyHostPhytoryTheme('precision-dark', { doc: fakeDoc, getThemeService: () => null })
  assert.equal(attrs.body.has('data-ds-dark-theme'), true)
  applyHostPhytoryTheme('archival-light', { doc: fakeDoc, getThemeService: () => null })
  assert.equal(attrs.body.has('data-ds-dark-theme'), false)

  assert.equal(shouldAutoCollapseForPresentation({ route: 'session', stagePresentation: true }), true)
  assert.equal(shouldAutoCollapseForPresentation({ route: 'atlas-viewer', stagePresentation: true }), true)
  assert.equal(shouldAutoCollapseForPresentation({ route: 'canvas', stagePresentation: true }), false)
  assert.equal(shouldAutoCollapseForPresentation({ route: 'aux', stagePresentation: true }), false)

  const enter = computePresentationCollapseTransition({
    wasPresenting: false,
    nextPresenting: true,
    currentCollapsed: false,
    collapsedBeforePresentation: null,
  })
  assert.deepEqual(enter, { stagePresenting: true, collapsedBeforePresentation: false, action: 'collapse', suppressFocus: true })

  const exitRestore = computePresentationCollapseTransition({
    wasPresenting: true,
    nextPresenting: false,
    currentCollapsed: true,
    collapsedBeforePresentation: false,
  })
  assert.deepEqual(exitRestore, { stagePresenting: false, collapsedBeforePresentation: null, action: 'restore', suppressFocus: false })

  assert.equal(cwdMatchesWorkspace('/tmp/ws-1/sub', '/tmp/ws-1/'), true)
  assert.equal(cwdMatchesWorkspace('/tmp/ws-10/sub', '/tmp/ws-1'), false)

  const now = 1_700_000_000_000
  assert.equal(resolveSessionTimeBucket(now - 1000, now), '今天')
  assert.equal(resolveSessionTimeBucket(now - 36 * 3600 * 1000, now), '昨天')
  assert.equal(resolveSessionTimeBucket(0, now), '更早')

  assert.deepEqual(
    extractArchiveActivity({ name: 'WorkspaceArchiveError', rpcError: { code: 'workspace/session-active', details: { activity: ['job-1'] } } }),
    ['job-1'],
  )
  assert.equal(formatActivityLabel({ label: '索引构建' }), '索引构建')

  const upstreamDicts = new Map([
    ['pluginManager', new Map([
      ['zh', { safety: '来源不明的插件可能损坏 DeepSeek Harness。' }],
      ['en', { safety: 'Untrusted plugins can damage DeepSeek Harness.' }],
    ])],
  ])
  let published = 0
  const changed = rebrandUpstreamLocaleDicts({
    dicts: upstreamDicts,
    snapshot: { active: 'zh' },
    publish: () => { published += 1 },
  })
  assert.equal(changed, true)
  assert.equal(published, 1)
  assert.equal(upstreamDicts.get('pluginManager').get('zh').safety, '来源不明的插件可能损坏 禾络（Phytory）。')
  assert.equal(upstreamDicts.get('pluginManager').get('en').safety, 'Untrusted plugins can damage Phytory.')

  const filtered = filterSidebarProjectsAndSessions({
    projects: [
      { id: 'c1', name: 'Alpha', archived: false, workspaceId: 'ws-1' },
      { id: 'c2', name: 'Beta', archived: false, workspaceId: 'ws-2' },
      { id: 'cu', name: 'Unbound', archived: false, workspaceId: null },
    ],
    sessions: {
      ids: ['s1', 's2', 'sub'],
      byId: {
        s1: { id: 's1', title: 'One', updatedAt: 2, cwd: '/ws/1' },
        s2: { id: 's2', title: 'Two', updatedAt: 1, cwd: '/ws/2' },
        sub: { id: 'sub', title: 'Sub', origin: 'subagent', updatedAt: 3, cwd: '/ws/1' },
      },
    },
    workspaces: [{ workspaceId: 'ws-1', title: 'W1', path: '/ws/1', sessionIds: ['s1'] }],
    defaultWorkspaceId: 'ws-1',
    associations: { status: 'ready', items: [] },
  })
  assert.deepEqual(filtered.projectRows.map(p => p.id), ['c1', 'cu'])
  assert.deepEqual(filtered.restRows.map(s => s.id), ['s1'])
})

// ---------------------------------------------------------------------------
// 2. Host Execution & Workspace Bridge direct adapter tests (no node:vm)
// ---------------------------------------------------------------------------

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

test('native session creation defaults to standard without domain extensions and resolves extension protocolPresets', async () => {
  const f = makeBridgeFixture()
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

  const extFixture = makeBridgeFixture('standard', {
    fetchImpl: async (url) => {
      if (url === '/thoughtdag/api/workbench/extensions') {
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              extensions: [{
                id: 'example-domain',
                name: 'Example Domain',
                protocolPresets: {
                  'investigation.v1': 'domain-investigation',
                  'investigation.v1:compare': 'domain-comparison',
                  researchTask: 'domain-research',
                  default: 'domain-default',
                },
              }],
            }
          },
        }
      }
      return { ok: false, status: 404, async json() { return {} } }
    },
  })
  const fallback = await extFixture.api.listPresets()
  assert.deepEqual(fallback.map(p => p.id), ['standard'])
  assert.equal(fallback[0].name, '标准模式')

  const registered = await extFixture.api.getRegisteredPresets()
  assert.equal(registered.protocolPresets['investigation.v1'], 'domain-investigation')
  await extFixture.api.create({ protocol: 'investigation.v1' })
  assert.equal(extFixture.calls.at(-1).value.agentPreset, 'domain-investigation')
  await extFixture.api.create({ protocol: 'investigation.v1', compareExplanations: true })
  assert.equal(extFixture.calls.at(-1).value.agentPreset, 'domain-comparison')
  await extFixture.api.create({ researchTask: true })
  assert.equal(extFixture.calls.at(-1).value.agentPreset, 'domain-research')
  await extFixture.api.create(undefined)
  assert.equal(extFixture.calls.at(-1).value.agentPreset, 'domain-default')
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

test('canvasExecution.listSkills prefers /thoughtdag/api/skills and falls back to remote.skills preserving source/path/modelInvocable', async () => {
  const fetchCalls = []
  let fetchMode = 'ok'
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
      if (fetchMode === 'ok') {
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              skills: [{
                name: 'ask-phytory',
                description: '禾络技能入口路由',
                source: 'project-dsh',
                path: '/ws/one/.dsh/skills/ask-phytory/SKILL.md',
                modelInvocable: false,
              }],
            }
          },
        }
      }
      return { ok: false, status: 503, async json() { return { error: 'unavailable' } } }
    },
  })

  const fromRoute = await api.listSkills({ workspaceId: 'ws-1' })
  assert.equal(fetchCalls[0].url, '/thoughtdag/api/skills?workspaceId=ws-1')
  assert.deepEqual(fromRoute, [{
    name: 'ask-phytory',
    description: '禾络技能入口路由',
    source: 'project-dsh',
    path: '/ws/one/.dsh/skills/ask-phytory/SKILL.md',
    modelInvocable: false,
  }])

  await api.listSkills('sess-legacy')
  assert.equal(fetchCalls[1].url, '/thoughtdag/api/skills?sessionId=sess-legacy')

  fetchMode = 'fail'
  const fallback = await api.listSkills({ sessionId: 'sess-fb' })
  assert.deepEqual(fallback, [
    { name: 'paper-plot', description: '期刊排版图', source: 'project-dsh', path: '/repo/.dsh/skills/paper-plot/SKILL.md', modelInvocable: false },
    { name: 'external-global', description: 'session:sess-fb', source: 'user-agents', path: '/Users/dev/.agents/skills/external-global/SKILL.md', modelInvocable: true },
  ])
})

test('canvasExecution.create passes custom cwd and bridges streamEvents and subagents without materials HTTP methods', async () => {
  const sessionCreates = []
  const { bridge, api } = makeBridgeFixture('standard', {
    sessions: {
      list: { getSnapshot: () => ({ byId: {} }) },
      create(opts) { sessionCreates.push(structuredClone(opts)); return 'sess-cwd-1' },
      retain: () => ({ ready: Promise.resolve({}), release() {} }),
    },
    fetchImpl: async (url) => {
      if (url.startsWith('/thoughtdag/api/session-events/')) {
        return { ok: true, status: 200, async json() { return { sessionId: 'sess-cwd-1', events: [{ seq: 3, type: 'step/start' }], nextSeq: 3, totalTokens: 42000, smartZone: 'normal' } } }
      }
      if (url === '/thoughtdag/api/subagents/dispatch') {
        return { ok: true, status: 202, async json() { return { job: { id: 'sub-1', status: 'queued' }, stats: { maxActive: 8 } } } }
      }
      return { ok: true, status: 200, async json() { return { extensions: [] } } }
    },
  })

  await api.create({ workspaceId: 'ws-1', cwd: '/tmp/worktree-slice-1', agentPreset: 'standard' })
  assert.equal(sessionCreates[0].cwd, '/tmp/worktree-slice-1')
  assert.equal(sessionCreates[0].workspaceId, 'ws-1')

  const streamed = await api.streamEvents('sess-cwd-1', { since: 2 })
  assert.equal(streamed.ok, true)
  assert.equal(streamed.nextSeq, 3)

  const dispatched = await api.subagents.dispatch({ lane: 'foreground', prompt: 'run slice', cwd: '/tmp/worktree-slice-1' })
  assert.equal(dispatched.job.id, 'sub-1')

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
  assert.deepEqual(rm.getWorkspacesState(), { phase: 'ready', items: [] })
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

// ---------------------------------------------------------------------------
// 3. Hooks-capable virtual-tree React harness for Controller/Sidebar tests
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

// ---------------------------------------------------------------------------
// 4. ADR-0014 Model Connection controller + UI tests (direct imports)
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// 5. Sidebar Shell, Workspace/Session Tree, Presentation & Onboarding tests
// ---------------------------------------------------------------------------

async function mountSidebarDirect(t, options = {}) {
  const { React, mount } = createTestReact()
  const cleanups = []
  const calls = []
  let activePanel = options.activePanel ?? WORKBENCH_PANEL_ID
  let collapsed = options.collapsed ?? false
  let currentLocale = options.locale ?? 'zh'
  let workspaceItems = options.workspaces ?? []
  let defaultWorkspaceId = options.defaultWorkspaceId ?? null
  let projectRows = options.projects ?? [{ id: 'proj-1', name: '拟南芥信号通路', archived: false }]
  let activeProjectId = options.activeProjectId ?? (projectRows[0]?.id ?? null)
  let createdCanvasSeq = 0
  const projectSource = options.source ?? 'project'
  const sessionSnapshot = options.sessions ?? { ids: [], byId: {} }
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
  const notifyMode = () => { for (const fn of modeListeners) fn() }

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
      if (workbenchMode.route === 'session') workbenchMode.workspaceId = normalized || null
      notifyMode()
    },
    readWorkbenchMode() { return { ...workbenchMode } },
    subscribeWorkbenchMode(fn) { modeListeners.add(fn); return () => modeListeners.delete(fn) },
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
  const importWorkbench = () => {
    if (workbenchLoadMode === 'reject') return Promise.reject(workbenchError)
    if (workbenchLoadMode === 'deferred') {
      return new Promise((resolve, reject) => {
        resolveDeferredWorkbench = () => resolve({ BRAND: brand, sidebarBridge })
        rejectDeferredWorkbench = (err = workbenchError) => reject(err)
      })
    }
    return Promise.resolve({ BRAND: brand, sidebarBridge })
  }

  let mounted = null
  const upstreamDicts = options.upstreamDicts ?? new Map()
  let publishCount = 0

  const ctx = {
    sessions: {
      list: { getSnapshot: () => sessionSnapshot },
      retain: () => ({ ready: Promise.resolve({}), release() {} }),
      ...(typeof options.createSession === 'function'
        ? { create: async (input) => { calls.push({ kind: 'createSession', input }); return options.createSession(input) } }
        : {}),
      ...(typeof options.sessionSearch === 'function' ? { search: options.sessionSearch } : {}),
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
      entriesOfSlot(name) { return [...(slotEntries.get(name) ?? [])] },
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
      dicts: upstreamDicts,
      snapshot: { active: currentLocale },
      publish() { publishCount += 1 },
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

  const win = {
    setTimeout() { return 1 },
    clearTimeout() {},
    addEventListener(type, fn) {
      const set = windowListeners.get(type) ?? new Set()
      set.add(fn)
      windowListeners.set(type, set)
    },
    removeEventListener(type, fn) { windowListeners.get(type)?.delete(fn) },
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

  const doc = {
    title: options.initialTitle ?? 'Phytory 禾络',
    head,
    documentElement: { setAttribute() {} },
    body: { setAttribute() {}, removeAttribute() {} },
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
    removeEventListener(type, fn) { documentListeners.get(type)?.delete(fn) },
  }

  const storage = new Map()
  const plugin = createDshThoughtDagPlugin((name) => {
    assert.equal(name, 'react')
    return React
  }, {
    win,
    doc,
    storage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => { storage.set(key, String(value)) },
    },
    loc: { search: '', protocol: 'http:', origin: 'http://127.0.0.1:3080' },
    cssText: clientCssText,
    hasDshDesktop: false,
    importWorkbench,
    fetchImpl: async (url, fetchOptions) => {
      if (url === '/thoughtdag/api/workbench/state/workspace-onboarding') {
        if (fetchOptions?.method === 'PUT') {
          const body = JSON.parse(fetchOptions.body)
          defaultWorkspaceId = body.defaultWorkspaceId ?? null
          calls.push({ kind: 'putOnboarding', url, body })
          return { ok: true, status: 200, async json() { return body } }
        }
        calls.push({ kind: 'getOnboarding', url })
        return { ok: true, status: 200, async json() { return { defaultWorkspaceId } } }
      }
      return { ok: true, status: 200, async json() { return { extensions: [] } } }
    },
  })

  plugin.apply(ctx)

  const sidebarEntry = (slotEntries.get('sidebar') ?? [])[0]
  assert.ok(sidebarEntry, 'sidebar slot must be registered')

  const useSessions = (selector) => selector(sessionSnapshot)
  const useWorkspaces = (selector) => selector({ items: workspaceItems, archivedSessionIds, pinnedSessionIds })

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
  })

  await mounted.flush()

  return {
    tree: () => mounted.tree(),
    rerender: () => mounted.rerender(),
    flush: (turns) => mounted.flush(turns),
    calls,
    focusLog: mounted.focusLog,
    styles,
    slotEntries,
    localeDicts,
    doc,
    get publishCount() { return publishCount },
    windowListeners,
    documentListeners,
    get activePanel() { return activePanel },
    get collapsed() { return collapsed },
    setActivePanel(panelId) { activePanel = panelId; return mounted.rerender() },
    setCollapsed(next) { collapsed = next; return mounted.rerender() },
    setLocale(next) { currentLocale = next; for (const fn of localeListeners) fn(); return mounted.rerender() },
    setWorkspaces(next) { workspaceItems = next; return mounted.rerender() },
    setWorkbenchMode(patch) { Object.assign(workbenchMode, patch); notifyMode(); return mounted.rerender() },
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

test('entry wires settings.onboarding welcome-notice, rebrands hero mark/title/upstream locale, and removes .dsh-td-sidebar-home', async t => {
  const upstreamDicts = new Map([
    ['pluginManager', new Map([
      ['zh', { installGuideSafety: '来源不明的插件可能损坏 DeepSeek Harness。' }],
      ['en', { installGuideSafety: 'Untrusted plugins can damage DeepSeek Harness.' }],
    ])],
  ])
  const s = await mountSidebarDirect(t, {
    activePanel: WORKBENCH_PANEL_ID,
    collapsed: false,
    initialTitle: 'DeepSeek Harness',
    upstreamDicts,
  })

  assert.equal(s.doc.title, 'Phytory 禾络')
  assert.ok(s.slotEntries.get('conversation.hero.brand.mark')?.some(e => e.options.priority === -100))
  const welcomeSlot = (s.slotEntries.get('settings.onboarding') ?? []).find(e => e.options.id === 'welcome-notice')
  assert.ok(welcomeSlot && welcomeSlot.options.order === -100 && welcomeSlot.options.priority === -100)
  const dicts = s.localeDicts.get('dsh-thoughtdag-workbench')
  assert.ok(dicts?.zh?.welcomeTitle?.includes('禾络'))
  assert.equal(/DeepSeek Harness/i.test(dicts?.zh?.welcomeBody ?? ''), false)
  assert.equal(/DeepSeek Harness/i.test(dicts?.en?.welcomeBody ?? ''), false)
  assert.equal(upstreamDicts.get('pluginManager').get('zh').installGuideSafety, '来源不明的插件可能损坏 禾络（Phytory）。')
  assert.equal(upstreamDicts.get('pluginManager').get('en').installGuideSafety, 'Untrusted plugins can damage Phytory.')
  assert.ok(s.publishCount >= 1)

  assert.equal(findOne(s.tree(), n => hasClass(n, 'dsh-td-sidebar-home')), null)
  assert.equal(findOne(s.tree(), n => 'data-td-sidebar-return' in n.props), null)
  s.setCollapsed(true)
  assert.equal(findOne(s.tree(), n => hasClass(n, 'dsh-td-sidebar-home')), null)
  assert.equal(findOne(s.tree(), n => 'data-td-sidebar-return' in n.props), null)
  assert.equal(clientCssText.includes('.dsh-td-sidebar-home'), false)
})

test('brand mark and wordmark act as sibling home button across expanded/collapsed states without affecting collapse toggle focus', async t => {
  const s = await mountSidebarDirect(t, { activePanel: 'host-chat', collapsed: false, locale: 'zh' })
  const brandBar = findOne(s.tree(), n => hasClass(n, 'dsh-td-sidebar-brand'))
  const toggleBtn = findOne(brandBar, n => n.tag === 'button' && 'data-td-sidebar-toggle' in n.props)
  const brandBtn = findOne(brandBar, n => n.tag === 'button' && !('data-td-sidebar-toggle' in n.props))
  assert.ok(brandBar && toggleBtn && brandBtn)
  assert.equal(brandBtn.parent, brandBar)
  assert.equal(toggleBtn.parent, brandBar)

  const markImg = findOne(brandBtn, c => c.tag === 'img' && 'data-phytory-mark' in c.props)
  assert.ok(markImg && markImg.props.alt === 'Phytory 禾络' && !('title' in markImg.props))
  assert.equal(textOf(findOne(brandBtn, n => hasClass(n, 'dsh-td-sidebar-wordmark'))), 'Phytory禾络')
  assert.equal(brandBtn.props['aria-label'], '返回画布工作台')

  s.setLocale('en')
  assert.equal(findOne(s.tree(), n => 'data-td-sidebar-brand-home' in n.props).props['aria-label'], 'Back to canvas workbench')
  s.setLocale('zh')

  brandBtn.props.onClick()
  await s.flush()
  assert.deepEqual(
    s.calls.filter(c => c.kind === 'openCanvas' || c.kind === 'selectPanel'),
    [{ kind: 'openCanvas' }, { kind: 'selectPanel', panelId: WORKBENCH_PANEL_ID }],
  )
  assert.equal(findOne(s.tree(), n => 'data-td-sidebar-brand-home' in n.props).props['aria-current'], 'page')

  s.focusLog.length = 0
  findOne(s.tree(), n => 'data-td-sidebar-toggle' in n.props).props.onClick()
  await s.flush()
  assert.equal(s.collapsed, true)
  assert.ok(s.focusLog.length >= 1 && s.focusLog.every(el => 'data-td-sidebar-toggle' in el.props))

  s.setActivePanel('host-settings')
  s.calls.length = 0
  findOne(s.tree(), n => 'data-td-sidebar-brand-home' in n.props).props.onClick()
  await s.flush()
  assert.equal(s.collapsed, true)
  assert.deepEqual(
    s.calls.filter(c => c.kind === 'openCanvas' || c.kind === 'selectPanel' || c.kind === 'toggleSidebar'),
    [{ kind: 'openCanvas' }, { kind: 'selectPanel', panelId: WORKBENCH_PANEL_ID }],
  )

  const hero = await mountSidebarDirect(t, { mount: 'hero-mark' })
  assert.equal(findOne(hero.tree(), c => c.tag === 'img' && 'data-phytory-mark' in c.props).props.title, 'Phytory 禾络')
})

test('brand button error alert and conditional return bar off-canvas behavior', async t => {
  const errS = await mountSidebarDirect(t, {
    activePanel: 'host-chat',
    collapsed: false,
    workbenchLoadMode: 'reject',
    workbenchError: new Error('workbench chunk offline'),
  })
  findOne(errS.tree(), n => 'data-td-sidebar-brand-home' in n.props).props.onClick()
  await errS.flush()
  assert.ok(findOne(errS.tree(), n => n.props?.role === 'alert' && textOf(n).includes('workbench chunk offline')))
  assert.deepEqual(errS.calls.filter(c => c.kind === 'selectPanel'), [])

  const s = await mountSidebarDirect(t, { activePanel: 'host-chat', collapsed: false, locale: 'zh' })
  const aside = s.tree()
  const brandIndex = aside.children.findIndex(n => hasClass(n, 'dsh-td-sidebar-brand'))
  const returnIndex = aside.children.findIndex(n => 'data-td-sidebar-return' in (n?.props ?? {}))
  assert.equal(returnIndex, brandIndex + 1)
  const returnBar = aside.children[returnIndex]
  assert.equal(textOf(returnBar), '返回画布工作台')
  assert.equal(findOne(returnBar, n => n.tag === 'kbd'), null)
  assert.equal(s.windowListeners.get('keydown')?.size ?? 0, 0)
  assert.equal(s.documentListeners.get('keydown')?.size ?? 0, 0)

  s.setCollapsed(true)
  assert.equal(findOne(s.tree(), n => 'data-td-sidebar-return' in n.props), null)
  s.setCollapsed(false)
  findOne(s.tree(), n => 'data-td-sidebar-return' in n.props).props.onClick()
  await s.flush()
  assert.equal(s.activePanel, WORKBENCH_PANEL_ID)
  assert.equal(findOne(s.tree(), n => 'data-td-sidebar-return' in n.props), null)
})

test('simultaneous collapsible Canvas/Session sections, host-chat escape hatch, deferred hydration, and error guards', async t => {
  const now = Date.now()
  const s = await mountSidebarDirect(t, {
    activePanel: 'host-chat',
    collapsed: false,
    locale: 'zh',
    workspaces: [{ workspaceId: 'ws-alpha', title: '实验性能分析', path: '/tmp/ws-alpha', sessionIds: ['sess-1'] }],
    defaultWorkspaceId: 'ws-alpha',
    projects: [
      { id: 'proj-alpha', name: '延迟突增排查｜根因定位', archived: false, workspaceId: 'ws-alpha' },
      { id: 'proj-unbound', name: '本地吞吐基线｜未绑定', archived: false, workspaceId: null },
    ],
    sessions: {
      ids: ['sess-1'],
      byId: { 'sess-1': { id: 'sess-1', title: '批量查询延迟分析', updatedAt: now - 1000, cwd: '/tmp/ws-alpha' } },
    },
    associations: [
      { projectId: 'proj-alpha', projectName: '延迟突增排查｜根因定位', sessionId: 'sess-1', source: 'reference', lifecycle: 'active', associationState: 'recorded' },
    ],
  })

  assert.equal(findOne(s.tree(), n => 'data-td-browser-tab' in (n?.props ?? {})), null)
  assert.match(textOf(findOne(s.tree(), n => n.props?.['data-td-section-toggle'] === 'canvases')), /画布 \(2\)/)
  assert.match(textOf(findOne(s.tree(), n => n.props?.['data-td-section-toggle'] === 'sessions')), /会话 \(1\)/)
  assert.equal(textOf(findOne(s.tree(), n => n.props?.['data-td-canvas-unbound'] === 'proj-unbound')), '未绑定')
  assert.equal(textOf(findOne(s.tree(), n => n.props?.['data-td-session-canvas-linked'] === 'sess-1')), '关联画布')

  findOne(s.tree(), n => n.props?.['data-td-session'] === 'sess-1').props.onClick()
  await s.flush()
  assert.deepEqual(
    s.calls.filter(c => c.kind === 'selectPanel' || c.kind === 'openSessionMode' || c.kind === 'openHostSession'),
    [
      { kind: 'selectPanel', panelId: WORKBENCH_PANEL_ID },
      { kind: 'openSessionMode', sessionId: 'sess-1', options: { workspaceId: 'ws-alpha' } },
    ],
  )

  s.calls.length = 0
  findOne(s.tree(), n => n.props?.['data-td-session-more'] === 'sess-1').props.onClick()
  await s.flush()
  findOne(s.tree(), n => n.props?.['data-td-action'] === 'open-in-host').props.onClick()
  await s.flush()
  assert.deepEqual(
    s.calls.filter(c => c.kind === 'openHostSession' || c.kind === 'selectPanel'),
    [{ kind: 'openHostSession', id: 'sess-1' }, { kind: 'selectPanel', panelId: null }],
  )

  // Deferred hydration
  const deferred = await mountSidebarDirect(t, {
    activePanel: 'host-chat',
    collapsed: false,
    workbenchLoadMode: 'deferred',
    sessions: { ids: ['sess-defer'], byId: { 'sess-defer': { id: 'sess-defer', title: '延迟加载会话', updatedAt: now } } },
  })
  findOne(deferred.tree(), n => n.props?.['data-td-session'] === 'sess-defer').props.onClick()
  await deferred.flush()
  assert.equal(deferred.activePanel, WORKBENCH_PANEL_ID)
  assert.deepEqual(deferred.calls.filter(c => c.kind === 'openSessionMode'), [])
  deferred.resolveWorkbench()
  await deferred.flush()
  assert.deepEqual(deferred.calls.filter(c => c.kind === 'openSessionMode'), [{ kind: 'openSessionMode', sessionId: 'sess-defer', options: {} }])

  // Error surface & guarded selectPanel failure
  const failed = await mountSidebarDirect(t, {
    activePanel: 'host-chat',
    collapsed: false,
    workbenchLoadMode: 'reject',
    workbenchError: new Error('session chunk unreachable'),
    sessions: { ids: ['sess-err'], byId: { 'sess-err': { id: 'sess-err', title: '异常测试会话', updatedAt: now } } },
  })
  findOne(failed.tree(), n => n.props?.['data-td-session'] === 'sess-err').props.onClick()
  await failed.flush()
  assert.ok(findOne(failed.tree(), n => n.props?.role === 'alert' && textOf(n).includes('session chunk unreachable')))

  const noPanelMode = await mountSidebarDirect(t, { activePanel: 'host-chat', collapsed: false, selectPanelThrows: true })
  findOne(noPanelMode.tree(), n => 'data-td-sidebar-brand-home' in n.props).props.onClick()
  await noPanelMode.flush()
  assert.deepEqual(noPanelMode.calls.filter(c => c.kind === 'openCanvas'), [{ kind: 'openCanvas' }])
  assert.equal(findOne(noPanelMode.tree(), n => n.tag === 'p' && n.props?.role === 'alert'), null)
})

test('top workspace switcher filters canvases/sessions, manages default workspace, rename/delete, collapsed rail, and standalone WorkbenchWorkspaces', async t => {
  const now = Date.now()
  const s = await mountSidebarDirect(t, {
    activePanel: WORKBENCH_PANEL_ID,
    collapsed: false,
    locale: 'zh',
    workspaces: [
      { workspaceId: 'ws-1', title: '工作区一', path: '/tmp/ws-1', sessionIds: ['s-1'] },
      { workspaceId: 'ws-2', title: '工作区二', path: '/tmp/ws-2', sessionIds: ['s-2'] },
    ],
    defaultWorkspaceId: 'ws-1',
    projects: [
      { id: 'c-1', name: '干旱画布', archived: false, workspaceId: 'ws-1' },
      { id: 'c-2', name: '对照画布', archived: false, workspaceId: 'ws-2' },
      { id: 'c-unbound', name: '通用草稿', archived: false, workspaceId: null },
    ],
    sessions: {
      ids: ['s-1', 's-2', 's-cwd'],
      byId: {
        's-1': { id: 's-1', title: '干旱指标分析', updatedAt: now - 1000, cwd: '/tmp/ws-1' },
        's-2': { id: 's-2', title: '对照实验记录', updatedAt: now - 2000, cwd: '/tmp/ws-2' },
        's-cwd': { id: 's-cwd', title: '按路径匹配会话', updatedAt: now - 3000, cwd: '/tmp/ws-2/subdir' },
      },
    },
    pinnedSessionIds: ['s-1'],
    createSession: async () => ({ sessionId: 's-new-1' }),
  })

  const filterSelect = findOne(s.tree(), n => 'data-td-workspace-filter' in n.props)
  assert.equal(filterSelect.props.value, 'ws-1')
  assert.ok(findOne(s.tree(), n => n.props?.['data-td-project'] === 'c-1'))
  assert.equal(findOne(s.tree(), n => n.props?.['data-td-project'] === 'c-2'), null)

  filterSelect.props.onChange({ target: { value: 'ws-2' } })
  await s.flush()
  assert.deepEqual(s.calls.filter(c => c.kind === 'setWorkspaceFilter'), [{ kind: 'setWorkspaceFilter', workspaceId: 'ws-2' }])
  assert.ok(findOne(s.tree(), n => n.props?.['data-td-session'] === 's-cwd'))

  findOne(s.tree(), n => 'data-td-session-add' in n.props).props.onClick()
  await s.flush()
  assert.ok(s.calls.some(c => c.kind === 'createSession'))
  assert.ok(s.calls.some(c => c.kind === 'openSessionMode' && c.sessionId === 's-new-1'))

  // Open management panel, switch default workspace, rename, delete
  findOne(s.tree(), n => 'data-td-workspace-manage-toggle' in n.props).props.onClick()
  await s.flush()
  findOne(s.tree(), n => n.props?.['data-td-workspace-more'] === 'ws-2').props.onClick()
  await s.flush()
  findOne(s.tree(), n => n.props?.['data-td-action'] === 'ws-set-default').props.onClick()
  await s.flush()
  assert.ok(s.calls.some(c => c.kind === 'putOnboarding' && c.body.defaultWorkspaceId === 'ws-2'))
  assert.ok(s.calls.some(c => c.kind === 'windowEvent' && c.type === 'wb-default-workspace-changed' && c.detail?.defaultWorkspaceId === 'ws-2'))

  s.dispatchWindowEvent('wb-default-workspace-changed', { defaultWorkspaceId: null })
  await s.flush()
  assert.equal(findOne(s.tree(), n => 'data-td-workspace-filter' in n.props).props.value, '')

  // Rename workspace
  findOne(s.tree(), n => n.props?.['data-td-workspace-more'] === 'ws-2').props.onClick()
  await s.flush()
  findOne(s.tree(), n => n.props?.['data-td-action'] === 'ws-rename').props.onClick()
  await s.flush()
  findOne(s.tree(), n => 'data-td-workspace-rename' in n.props).props.onChange({ target: { value: '工作区二修订' } })
  await s.flush()
  findOne(s.tree(), n => 'data-td-workspace-rename' in n.props).props.onKeyDown({ key: 'Enter', preventDefault() {} })
  await s.flush()
  assert.deepEqual(s.calls.filter(c => c.kind === 'renameWorkspace'), [{ kind: 'renameWorkspace', id: 'ws-2', title: '工作区二修订' }])

  // Delete workspace confirmation
  findOne(s.tree(), n => n.props?.['data-td-workspace-more'] === 'ws-2').props.onClick()
  await s.flush()
  findOne(s.tree(), n => n.props?.['data-td-action'] === 'ws-delete').props.onClick()
  await s.flush()
  findOne(s.tree(), n => 'data-td-workspace-delete-confirm' in n.props).props.onClick()
  await s.flush()
  assert.deepEqual(s.calls.filter(c => c.kind === 'deleteWorkspace'), [{ kind: 'deleteWorkspace', id: 'ws-2' }])

  // Collapsed rail folder toggle opens inline management in sync
  const rail = await mountSidebarDirect(t, {
    activePanel: 'host-chat',
    collapsed: true,
    workspaces: [{ workspaceId: 'ws-1', title: '主工作区', sessionIds: ['s-1'] }],
    defaultWorkspaceId: 'ws-1',
  })
  const visibleButtons = findAll(rail.tree(), n => n.tag === 'button' && !isHiddenInTree(n))
  assert.equal(visibleButtons.length, 4)
  findOne(rail.tree(), n => 'data-td-sidebar-workspaces-toggle' in n.props).props.onClick()
  await rail.flush()
  assert.equal(rail.collapsed, false)
  assert.ok(findOne(rail.tree(), n => 'data-td-workspace-management' in n.props))

  // Controlled standalone WorkbenchWorkspaces
  const observed = []
  const controlled = await mountSidebarDirect(t, {
    mount: 'workspaces',
    workspaces: [{ workspaceId: 'ws-ctrl', title: '受控工作区', sessionIds: [] }],
    defaultWorkspaceId: 'ws-ctrl',
    workspacesProps: {
      workspaceManagementOpen: false,
      onWorkspaceManagementOpenChange: (next) => observed.push(next),
    },
  })
  const treeBefore = controlled.tree()
  findOne(treeBefore, n => 'data-td-workspace-manage-toggle' in n.props).props.onClick()
  await controlled.flush()
  assert.deepEqual(observed, [true])
  assert.equal(controlled.tree(), treeBefore)
})

test('CanvasSidebar collapses on Presentation Mode (Session + Extension Panel #F7), handles canvas rename (#F8), and sidebar search (#F12/#F13)', async t => {
  const expanded = await mountSidebarDirect(t, {
    activePanel: WORKBENCH_PANEL_ID,
    collapsed: false,
    initialMode: { route: 'session', workspaceId: 'ws-1', stagePresentation: false },
    projects: [
      { id: 'proj-1', name: '初始画布', archived: false },
      { id: 'proj-2', name: '对照画布', archived: false },
    ],
  })

  // Presentation Mode enter/exit without focus steal
  expanded.setWorkbenchMode({ stagePresentation: true })
  await expanded.flush()
  assert.equal(expanded.collapsed, true)
  assert.equal(expanded.focusLog.length, 0)
  expanded.setWorkbenchMode({ stagePresentation: false })
  await expanded.flush()
  assert.equal(expanded.collapsed, false)

  // Extension Panel presentation mode (#F7)
  expanded.setWorkbenchMode({ route: 'atlas-viewer', stagePresentation: true })
  await expanded.flush()
  assert.equal(expanded.collapsed, true)
  expanded.setWorkbenchMode({ route: 'canvas', stagePresentation: false })
  await expanded.flush()
  assert.equal(expanded.collapsed, false)

  // Pre-collapsed sidebar stays collapsed with zero toggleSidebar calls
  const preCollapsed = await mountSidebarDirect(t, {
    activePanel: WORKBENCH_PANEL_ID,
    collapsed: true,
    initialMode: { route: 'session', workspaceId: 'ws-1', stagePresentation: false },
    source: 'corpus',
  })
  const togglesBefore = preCollapsed.calls.filter(c => c.kind === 'toggleSidebar').length
  preCollapsed.setWorkbenchMode({ stagePresentation: true })
  await preCollapsed.flush()
  preCollapsed.setWorkbenchMode({ stagePresentation: false })
  await preCollapsed.flush()
  assert.equal(preCollapsed.calls.filter(c => c.kind === 'toggleSidebar').length, togglesBefore)

  // #F8: + 新建画布 lands directly without opening rename form; manual rename closes on Escape / outside pointerdown / nav
  findOne(expanded.tree(), n => 'data-td-canvas-add' in n.props).props.onClick()
  await expanded.flush()
  assert.equal(findOne(expanded.tree(), n => 'data-td-canvas-rename-form' in (n?.props ?? {})), null)

  const openManualRename = async (canvasId) => {
    findOne(expanded.tree(), n => n.props?.['data-td-canvas-more'] === canvasId).props.onClick()
    await expanded.flush()
    findOne(expanded.tree(), n => n.props?.['data-td-action'] === 'canvas-rename').props.onClick()
    await expanded.flush()
    assert.ok(findOne(expanded.tree(), n => n.props?.['data-td-canvas-rename-form'] === canvasId))
  }
  await openManualRename('proj-1')
  expanded.dispatchDocumentEvent('keydown', { key: 'Escape', isComposing: false, preventDefault() {} })
  await expanded.flush()
  assert.equal(findOne(expanded.tree(), n => 'data-td-canvas-rename-form' in (n?.props ?? {})), null)

  await openManualRename('proj-1')
  expanded.dispatchDocumentEvent('pointerdown', { target: { closest: () => null } })
  await expanded.flush()
  assert.equal(findOne(expanded.tree(), n => 'data-td-canvas-rename-form' in (n?.props ?? {})), null)

  await openManualRename('proj-1')
  expanded.setActiveProject('proj-2')
  await expanded.flush()
  assert.equal(findOne(expanded.tree(), n => 'data-td-canvas-rename-form' in (n?.props ?? {})), null)

  // #F12/#F13: #td-sidebar-search, wb-focus-sidebar-search, and 默认画布 corpus label
  const searchInput = findOne(preCollapsed.tree(), n => 'data-td-workspaces-search' in (n?.props ?? {}))
  assert.equal(searchInput.props.id, 'td-sidebar-search')
  assert.equal(textOf(findOne(preCollapsed.tree(), n => 'data-td-corpus' in (n?.props ?? {}))), '默认画布')
  preCollapsed.dispatchWindowEvent('wb-focus-sidebar-search')
  await preCollapsed.flush()
  assert.equal(preCollapsed.collapsed, false)
})

// ---------------------------------------------------------------------------
// 6. Direct Host Shell Stylesheet token & parity checks (client-src/client.css)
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
    sameSelectorList(rule, ['.dsh-td-sidebar', '.dsh-td-ws']),
  )
  assert.equal(lightTokenBlocks.length, 1)
  const darkTokenBlocks = allRules.filter((rule) =>
    sameSelectorList(rule, ['[data-ds-dark-theme] .dsh-td-sidebar', '[data-ds-dark-theme] .dsh-td-ws']),
  )
  assert.equal(darkTokenBlocks.length, 1)

  const lightVars = parseVars(lightTokenBlocks[0].body)
  const darkVars = parseVars(darkTokenBlocks[0].body)
  assert.equal(lightVars.get('--td-surface'), '#faf9f6')
  assert.equal(lightVars.get('--td-accent'), '#1f5e4b')
  assert.deepEqual([...lightVars.keys()].filter((name) => !darkVars.has(name)), [])

  const tokenRules = new Set([lightTokenBlocks[0], darkTokenBlocks[0]])
  for (const themeId of ['precision-dark', 'command-dark']) {
    const matches = allRules.filter((rule) =>
      sameSelectorList(rule, [
        `[data-phytory-theme="${themeId}"] .dsh-td-sidebar`,
        `[data-phytory-theme="${themeId}"] .dsh-td-ws`,
      ]),
    )
    assert.equal(matches.length, 1, `sidebar stylesheet must declare Phytory theme tokens for ${themeId}`)
    tokenRules.add(matches[0])
    const themeVars = parseVars(matches[0].body)
    assert.deepEqual([...lightVars.keys()].filter((name) => !themeVars.has(name)), [])
  }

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
  const plugin = registrations[0].factory((name) => {
    assert.equal(name, 'react')
    return { createElement() {} }
  })
  assert.deepEqual([...plugin.inject], [...DSH_THOUGHTDAG_INJECT])

  const registeredSlots = []
  plugin.apply({
    sessions: { list: { getSnapshot: () => ({ byId: {} }) } },
    uiSession: { sessionStatus: { getSnapshot: () => new Map(), subscribe: () => () => {} } },
    workspaces: { list: { getSnapshot: () => ({ phase: 'ready', state: 'ready', items: [] }) } },
    uiWorkspace: {},
    slots: {
      inject(_name, fn) { cleanups.push(fn()) },
      register(opts) { registeredSlots.push(opts.name); return () => {} },
    },
    layout: {},
    locale: { register: () => () => {}, bind: () => k => k },
    remote: { session: {} },
    effect(fn) { cleanups.push(fn()) },
  })
  assert.ok(styles.has(HOST_SHELL_CSS_ID), 'compiled bundle must inject extracted client.css')
  assert.ok(styles.get(HOST_SHELL_CSS_ID).textContent.includes('dialog.dsh-td-mc-dialog'))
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
  assert.equal(typeof sandboxWindow.__dshThoughtDagHost?.getModelConnectionSummary, 'function')

  for (const cleanup of cleanups.reverse()) cleanup?.()
  assert.equal(sandboxDoc.title, 'DeepSeek Harness')
})
