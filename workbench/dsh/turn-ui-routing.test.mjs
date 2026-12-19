import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { locateDshPackageJson } from '../../packages/workbench-protocols/src/host-runtime-env.mjs'
import { TURN_UI_HINT_SOURCE_KIND } from '../../packages/workbench-protocols/src/turn-ui-routing-contract.mjs'
import {
  DYNAMIC_SKILL_MOUNT_PATH,
  createDynamicSkillMountingHandler,
  createDynamicSkillMountingService,
} from './dynamic-skill-mounting.mjs'
import { registerPhytoryUiPrompt } from './phytory-ui-prompt.mjs'
import { apiJson, createMockLlm } from './test-host.mjs'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const dshHarnessPkg = locateDshPackageJson({ repoRoot: REPO_ROOT })

async function startMockDecisionServer(t, handler) {
  const requests = []
  const server = createServer((req, res) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf8')
      let jsonBody = null
      if (rawBody) {
        try {
          jsonBody = JSON.parse(rawBody)
        } catch {
          jsonBody = null
        }
      }
      const record = {
        method: req.method,
        url: req.url,
        headers: { ...req.headers },
        rawBody,
        jsonBody,
      }
      requests.push(record)
      Promise.resolve(handler(record, res, req)).catch((err) => {
        if (!res.headersSent) {
          res.writeHead(500, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ error: String(err?.message || err) }))
        }
      })
    })
  })

  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen)
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', rejectListen)
      resolveListen()
    })
  })

  const addr = server.address()
  const baseOrigin = `http://127.0.0.1:${addr.port}`
  t.after(async () => {
    if (typeof server.closeAllConnections === 'function') {
      server.closeAllConnections()
    }
    await new Promise((resolveClose) => server.close(() => resolveClose()))
  })

  return { server, baseOrigin, requests }
}

function createMockCtx({ magpieBaseUrl = null, apiKey = null, llm = null } = {}) {
  const services = new Map()
  if (magpieBaseUrl) {
    services.set('settings', {
      describe() {
        return [{
          ns: 'llm-pi-ai',
          revision: 1,
          value: {
            providers: {
              magpie: {
                baseURL: magpieBaseUrl,
                apiKeyEnv: 'MAGPIE_API_KEY',
              },
            },
          },
        }]
      },
    })
  }
  if (apiKey) {
    services.set('credentials', {
      async resolve(ref) {
        if (ref === 'MAGPIE_API_KEY') return { value: apiKey, source: 'vault' }
        return undefined
      },
    })
  }
  if (llm) {
    services.set('llm', llm)
  }
  return {
    get(name) {
      return services.get(name)
    },
  }
}

test(
  'Multi-turn KV Cache invariance: static systemPrompt.assemble() is byte-for-byte identical across prose, phytory_ui, artifact, and edit:<viewId> turns while <turn_ui_hint> injects transiently at agent/pre-step and methodology SKILL.md files stay untouched',
  { skip: !dshHarnessPkg && 'dsh runtime package not installed' },
  async (t) => {
    const require = createRequire(dshHarnessPkg)
    const { Context } = await import(require.resolve('@deepseek-ai/cordis'))
    const { default: SystemPrompt, renderPrompt } = await import(
      require.resolve('@deepseek-ai/dsh-system-prompt')
    )
    const { createUserMessage } = await import(require.resolve('@deepseek-ai/dsh-llm'))

    const root = await mkdtemp(join(tmpdir(), 'dsh-turn-ui-kv-'))
    t.after(async () => {
      await rm(root, { recursive: true, force: true })
    })

    // Verify core methodology SKILL.md files have zero git diff
    const methodologySkillDiff = execFileSync(
      'git',
      [
        'status',
        '--porcelain',
        '--',
        '.dsh/skills/grill-me/SKILL.md',
        '.dsh/skills/wayfinder/SKILL.md',
        '.dsh/skills/to-spec/SKILL.md',
        '.dsh/skills/to-tickets/SKILL.md',
      ],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    ).trim()
    assert.equal(methodologySkillDiff, '', 'Core methodology SKILL.md files must remain untouched')

    let nextRouteAnswers = [
      { name: 'modality', choice: 'prose' },
      { name: 'placement', choice: 'inline' },
    ]

    const mock = await startMockDecisionServer(t, async (record, res) => {
      if (record.method === 'GET' && record.url === '/v1/models') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({
          data: [{ id: 'router-fast', kind: 'decision', native_endpoints: ['/v1/decisions'] }],
        }))
        return
      }
      if (record.method === 'POST' && record.url === '/v1/decisions') {
        const qNames = (record.jsonBody?.questions ?? []).map((q) => q.name)
        assert.equal(qNames.includes('placement'), false, 'Host must never send placement question to /v1/decisions')
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ answers: nextRouteAnswers }))
    })

    const ctx = new Context()
    t.after(async () => {
      await ctx.fiber.dispose()
    })
    ctx.provide('sessionProjections')
    ctx.set('sessionProjections', {
      async register() {
        return { stateOf: () => undefined, release() {} }
      },
    })
    await ctx.plugin(SystemPrompt)
    const mockSettingsCtx = createMockCtx({ magpieBaseUrl: mock.baseOrigin })
    ctx.provide('settings')
    ctx.set('settings', mockSettingsCtx.get('settings'))

    registerPhytoryUiPrompt(ctx)
    const service = createDynamicSkillMountingService(ctx, {
      dynamicSkills: [], // Empty dynamic skill pool — UI routing must STILL execute!
      auditFile: join(root, 'audit.jsonl'),
      createUserMessage,
    })
    const handler = createDynamicSkillMountingHandler(ctx, {}, service)
    ctx.on('agent/pre-step', service.createPreStepHandler(), { prepend: true })

    const baselineSystemPrompt = renderPrompt(await ctx.systemPrompt.assemble())
    assert.match(baselineSystemPrompt, /## Generative Exploration Blocks \(```phytory-ui\)/)
    assert.match(baselineSystemPrompt, /## Generative Micro-App Artifacts \(```phytory-artifact\)/)
    assert.match(baselineSystemPrompt, /<turn_ui_hint>/)
    assert.match(baselineSystemPrompt, /advisory/i)

    const activeStageViews = [
      { viewId: 'cohort-overview', title: '队列方差分布', surface: 'phytory_ui' },
      { viewId: 'artifact-flow-sim', artifactId: 'flow-sim', title: '流场剖切微应用', surface: 'artifact' },
    ]

    const turnScenarios = [
      {
        turn: 1,
        prompt: '解释一下什么是多重假设检验中的 Benjamini-Hochberg 校正原理',
        answers: [
          { name: 'modality', choice: 'prose' },
          { name: 'placement', choice: 'inline' },
        ],
        stageViews: [],
        expectedModality: 'prose',
        expectedTargetAttr: 'target="new"',
      },
      {
        turn: 2,
        prompt: '读取 datasets/cohort.csv 并在工作区报表台生成各分组样本量与效应量探索视图',
        answers: [
          { name: 'modality', choice: 'phytory_ui' },
          { name: 'placement', choice: 'stage' },
        ],
        stageViews: [],
        expectedModality: 'phytory_ui',
        expectedTargetAttr: 'target="new"',
      },
      {
        turn: 3,
        prompt: '做一个二维流场剖切与雷诺数实时交互仿真微应用',
        answers: [
          { name: 'modality', choice: 'artifact' },
          { name: 'placement', choice: 'stage' },
          { name: 'target_action', choice: 'new' },
        ],
        stageViews: [activeStageViews[0]],
        expectedModality: 'artifact',
        expectedTargetAttr: 'target="new"',
      },
      {
        turn: 4,
        prompt: '给刚才这个流场剖切微应用加一个阈值滑块并调整配色对比度',
        answers: [
          { name: 'modality', choice: 'artifact' },
          { name: 'placement', choice: 'stage' },
          { name: 'target_action', choice: 'edit:artifact-flow-sim' },
        ],
        stageViews: activeStageViews,
        focusedStageViewId: 'artifact-flow-sim',
        expectedModality: 'artifact',
        expectedTargetAttr: 'target="edit:artifact-flow-sim"',
      },
    ]

    const agentObj = {
      id: 'sess-kv-1',
      agentPreset: 'standard',
      session: { id: 'sess-kv-1' },
    }

    for (const scenario of turnScenarios) {
      nextRouteAnswers = scenario.answers
      const rpcId = `rpc-kv-${scenario.turn}`
      const mountResp = await apiJson(handler, `/thoughtdag${DYNAMIC_SKILL_MOUNT_PATH}`, {
        method: 'POST',
        body: {
          sessionId: 'sess-kv-1',
          turnKey: rpcId,
          agentPreset: 'standard',
          prompt: scenario.prompt,
          activeStageViews: scenario.stageViews,
          ...(scenario.focusedStageViewId ? { focusedStageViewId: scenario.focusedStageViewId } : {}),
        },
      })
      assert.equal(mountResp.status, 200)
      assert.equal(mountResp.json.ok, true)
      assert.equal(mountResp.json.phase, 'none')
      assert.equal(mountResp.json.driver, 'decisions', 'Empty dynamic skill pool must preserve real Turn UI routing driver')
      assert.equal(mountResp.json.turnUiHint?.modality, scenario.expectedModality)

      const userMsg = createUserMessage({
        content: [{ type: 'text', text: scenario.prompt }],
        source: { kind: 'user', rpcId },
      })
      const stepDecision = await ctx.waterfall(
        'agent/pre-step',
        {
          agent: agentObj,
          messages: [userMsg],
          turn: scenario.turn,
          step: 1,
          signal: new AbortController().signal,
        },
        async () => ({ kind: 'enter', messages: [userMsg] }),
      )

      // 1. Original user message is untouched
      const userMsgs = stepDecision.messages.filter((m) => m.source?.kind === 'user')
      assert.equal(userMsgs.length, 1)
      assert.equal(userMsgs[0].content[0].text, scenario.prompt)

      // 2. Transient <turn_ui_hint> is injected with non-user source.kind
      const uiHints = stepDecision.messages.filter((m) => m.source?.kind === TURN_UI_HINT_SOURCE_KIND)
      assert.equal(uiHints.length, 1)
      const hintText = uiHints[0].content[0].text
      assert.match(hintText, new RegExp(`modality="${scenario.expectedModality}"`))
      assert.ok(hintText.includes(scenario.expectedTargetAttr), `Expected ${scenario.expectedTargetAttr} in:\n${hintText}`)
      if (scenario.turn === 4) {
        assert.match(hintText, /\.phytory\/artifacts\/flow-sim\//)
      }

      // 3. Static systemPrompt is BYTE-FOR-BYTE identical across every turn!
      const currentSystemPrompt = renderPrompt(await ctx.systemPrompt.assemble())
      assert.equal(
        Buffer.compare(Buffer.from(currentSystemPrompt, 'utf8'), Buffer.from(baselineSystemPrompt, 'utf8')),
        0,
        `systemPrompt bytes mutated on turn ${scenario.turn}`,
      )
    }
  },
)

test('Parallel Stage-1 + System One Turn UI Routing shares <= 2500ms budget in 1 RTT, skips in 0ms on /slash & greetings & zero-driver, and fails open on timeout/500', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-turn-ui-par-'))
  t.after(async () => {
    await rm(root, { recursive: true, force: true })
  })

  const skillDir = join(root, '.dsh', 'skills', 'matrix-qc')
  await mkdir(skillDir, { recursive: true })
  await writeFile(
    join(skillDir, 'SKILL.md'),
    '---\nname: matrix-qc\ndescription: Matrix quality control diagnostics.\n---\n\n# matrix-qc\n\nCheck matrix completeness.\n',
    'utf8',
  )
  const dynamicSkills = [
    {
      name: 'matrix-qc',
      rootDir: root,
      path: '.dsh/skills/matrix-qc/SKILL.md',
      role: 'research-action',
      description: 'Matrix quality control diagnostics.',
      routeSummary: 'Matrix quality control diagnostics.',
      group: 'qc',
      groupLabel: '质控',
    },
  ]

  // 1. Zero-driver configured -> 0ms immediate fail-open with zero throws
  const noDriverService = createDynamicSkillMountingService(createMockCtx({}), {
    dynamicSkills: [],
    auditFile: join(root, 'audit-nodriver.jsonl'),
  })
  const noDriverStart = Date.now()
  const noDriverRes = await noDriverService.mountForTurn({
    agentPreset: 'standard',
    prompt: '请画一张队列分布对比图',
  })
  assert.ok(Date.now() - noDriverStart < 50)
  assert.equal(noDriverRes.ok, true)
  assert.equal(noDriverRes.phase, 'none')
  assert.equal(noDriverRes.turnUiHint, undefined)

  // 2. Parallel Stage-1 + Turn UI Routing concurrency proof + 1 /v1/models prewarm + timeout fail-open
  let activeParallel = 0
  let maxParallel = 0
  let behavior = 'ok'
  const mock = await startMockDecisionServer(t, async (record, res) => {
    if (record.method === 'GET' && record.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        data: [{ id: 'router-fast', kind: 'decision', native_endpoints: ['/v1/decisions'] }],
      }))
      return
    }
    if (behavior === 'timeout') {
      await new Promise((r) => setTimeout(r, 350))
      if (!res.writableEnded) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ answers: [] }))
      }
      return
    }
    const parsed = JSON.parse(record.jsonBody.input)
    if (parsed.task === 'phytory_dynamic_skill_stage1_recall' || parsed.task === 'phytory_turn_ui_routing') {
      activeParallel += 1
      maxParallel = Math.max(maxParallel, activeParallel)
      await new Promise((r) => setTimeout(r, 45))
      activeParallel -= 1
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    if (parsed.task === 'phytory_dynamic_skill_stage1_recall') {
      res.end(JSON.stringify({
        answers: [
          { name: 'has_relevant_skill', probability: 0.91 },
          { name: 'candidate_1', choice: 'matrix-qc', probability: 0.91 },
        ],
      }))
      return
    }
    if (parsed.task === 'phytory_turn_ui_routing') {
      res.end(JSON.stringify({
        answers: [
          { name: 'modality', choice: 'phytory_ui' },
          { name: 'placement', choice: 'stage' },
          { name: 'target_action', choice: 'edit:cohort-qc' },
        ],
      }))
      return
    }
    res.end(JSON.stringify({
      answers: [
        { name: 'should_mount', probability: 0.94 },
        { name: 'skill_1', choice: 'matrix-qc' },
      ],
    }))
  })

  const service = createDynamicSkillMountingService(
    createMockCtx({ magpieBaseUrl: mock.baseOrigin }),
    {
      dynamicSkills,
      auditFile: join(root, 'audit-par.jsonl'),
      stage1TimeoutMs: 140,
      stage2TimeoutMs: 120,
      totalTimeoutMs: 220,
    },
  )

  // Explicit /slash and short greetings bypass in 0ms with ZERO HTTP requests
  const slashOut = await service.mountForTurn({
    agentPreset: 'standard',
    prompt: '/triage 核查新线索',
    activeStageViews: [{ viewId: 'cohort-qc', title: '质控总览', surface: 'phytory_ui' }],
  })
  assert.equal(slashOut.routeKind, 'explicit_slash')
  assert.equal(slashOut.turnUiHint, undefined)

  const ackOut = await service.mountForTurn({
    agentPreset: 'standard',
    prompt: '好的，谢谢',
    activeStageViews: [{ viewId: 'cohort-qc', title: '质控总览', surface: 'phytory_ui' }],
  })
  assert.equal(ackOut.routeKind, 'local_skip')
  assert.equal(ackOut.turnUiHint, undefined)
  assert.equal(mock.requests.length, 0, 'Slash commands and greetings must make ZERO HTTP calls')

  // Substantive prompt runs Stage-1 + Turn UI Routing in parallel
  const parRes = await service.mountForTurn({
    sessionId: 'sess-par-1',
    turnKey: 'rpc-par-1',
    agentPreset: 'standard',
    prompt: '运行矩阵质控并把质控总览视图改成按批次分组对比',
    activeStageViews: [{ viewId: 'cohort-qc', title: '质控总览', surface: 'phytory_ui', focused: true }],
  })
  assert.equal(parRes.phase, 'mounted')
  assert.deepEqual(parRes.mountedSkills.map((s) => s.id), ['matrix-qc'])
  assert.deepEqual(parRes.turnUiHint, {
    modality: 'phytory_ui',
    placement: 'stage',
    target: { mode: 'edit', viewId: 'cohort-qc' },
    reasonCode: 'ok',
  })
  assert.equal(maxParallel, 2, 'Stage-1 skill recall and Turn UI Routing must execute in parallel')
  assert.equal(
    mock.requests.filter((r) => r.method === 'GET' && r.url === '/v1/models').length,
    1,
    'Parallel batch must pre-warm /v1/models only once',
  )

  // Staged pre-step consumes BOTH <skill_content> AND <turn_ui_hint> with zero extra HTTP calls
  const callsBeforePreStep = mock.requests.length
  const preStepHandler = service.createPreStepHandler()
  const origUser = Object.freeze({
    id: 'u-par-1',
    role: 'user',
    source: Object.freeze({ kind: 'user', rpcId: 'rpc-par-1' }),
    content: Object.freeze([Object.freeze({ type: 'text', text: '运行矩阵质控并把质控总览视图改成按批次分组对比' })]),
  })
  const preStepRes = await preStepHandler(
    {
      agent: { id: 'sess-par-1', session: { id: 'sess-par-1' } },
      messages: [origUser],
      turn: 1,
      step: 1,
      signal: new AbortController().signal,
    },
    async () => ({ kind: 'enter', messages: [origUser] }),
  )
  assert.equal(mock.requests.length, callsBeforePreStep, 'Staged turn must not double-decide')
  assert.equal(preStepRes.messages.length, 3)
  assert.equal(preStepRes.messages[0], origUser)
  assert.equal(preStepRes.messages[1].source.kind, 'skill-invocation')
  assert.equal(preStepRes.messages[2].source.kind, TURN_UI_HINT_SOURCE_KIND)
  assert.match(preStepRes.messages[2].content[0].text, /target="edit:cohort-qc"/)

  // Timeout (> budget) fails open cleanly without throwing or blocking
  behavior = 'timeout'
  const toStart = Date.now()
  const toRes = await service.mountForTurn({
    sessionId: 'sess-par-1',
    turnKey: 'rpc-par-2',
    agentPreset: 'standard',
    prompt: '构建三维网格热力场可视化',
  })
  const elapsed = Date.now() - toStart
  assert.ok(elapsed < 1000, `Expected fail-open within bounded timeout, took ${elapsed}ms`)
  assert.equal(toRes.ok, true)
  assert.equal(toRes.phase, 'fail_open')
  assert.equal(toRes.turnUiHint, undefined)

  // Fallback to ctx.llm when Magpie is unconfigured
  const mockLlm = createMockLlm(({ options }) => {
    const parsed = JSON.parse(options.messages[0].content[0].text)
    if (parsed.task === 'phytory_turn_ui_routing') {
      return JSON.stringify({
        modality: 'artifact',
        placement: 'stage',
        target: 'new',
        reasonCode: 'custom_sim',
      })
    }
    return JSON.stringify({ candidates: [] })
  })
  const llmOnlyService = createDynamicSkillMountingService(
    createMockCtx({ llm: mockLlm.llm }),
    { dynamicSkills: [], auditFile: join(root, 'audit-llm-ui.jsonl') },
  )
  const llmUiRes = await llmOnlyService.mountForTurn({
    agentPreset: 'standard',
    prompt: '写一个离线反应动力学微分方程交互计算微应用',
  })
  assert.equal(llmUiRes.ok, true)
  assert.equal(llmUiRes.phase, 'none')
  assert.equal(llmUiRes.driver, 'llm', 'Empty skill pool falling back to ctx.llm must preserve driver: llm')
  assert.equal(llmUiRes.turnUiHint?.modality, 'artifact')
  assert.equal(llmUiRes.turnUiHint?.placement, 'stage')

  // Named batch correlation: Stage-1 failure preserves parallel turn_ui hint, and turn_ui failure preserves mounted skills
  let partialMode = 'stage1_fails_turn_ui_succeeds'
  const partialMock = await startMockDecisionServer(t, async (record, res) => {
    if (record.method === 'GET' && record.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        data: [{ id: 'router-fast', kind: 'decision', native_endpoints: ['/v1/decisions'] }],
      }))
      return
    }
    const parsed = JSON.parse(record.jsonBody.input)
    if (parsed.task === 'phytory_dynamic_skill_stage1_recall') {
      if (partialMode === 'stage1_fails_turn_ui_succeeds') {
        res.writeHead(500, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: 'stage1 error' }))
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        answers: [
          { name: 'has_relevant_skill', probability: 0.92 },
          { name: 'candidate_1', choice: 'matrix-qc', probability: 0.92 },
        ],
      }))
      return
    }
    if (parsed.task === 'phytory_turn_ui_routing') {
      if (partialMode === 'turn_ui_fails_stage1_succeeds') {
        res.writeHead(500, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: 'turn_ui error' }))
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        answers: [
          { name: 'modality', choice: 'artifact' },
          { name: 'placement', choice: 'stage' },
        ],
      }))
      return
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({
      answers: [
        { name: 'should_mount', probability: 0.95 },
        { name: 'skill_1', choice: 'matrix-qc' },
      ],
    }))
  })

  const partialService = createDynamicSkillMountingService(
    createMockCtx({ magpieBaseUrl: partialMock.baseOrigin }),
    {
      dynamicSkills,
      auditFile: join(root, 'audit-partial.jsonl'),
    },
  )

  const stage1FailedOut = await partialService.mountForTurn({
    sessionId: 'sess-partial-1',
    turnKey: 'rpc-partial-1',
    agentPreset: 'standard',
    prompt: '构建一个流场剖切微应用并检查矩阵完整性',
  })
  assert.equal(stage1FailedOut.phase, 'fail_open')
  assert.deepEqual(stage1FailedOut.mountedSkills, [])
  assert.equal(stage1FailedOut.turnUiHint?.modality, 'artifact')

  partialMode = 'turn_ui_fails_stage1_succeeds'
  const turnUiFailedOut = await partialService.mountForTurn({
    sessionId: 'sess-partial-1',
    turnKey: 'rpc-partial-2',
    agentPreset: 'standard',
    prompt: '执行矩阵完整性核查',
  })
  assert.equal(turnUiFailedOut.phase, 'mounted')
  assert.deepEqual(turnUiFailedOut.mountedSkills.map((s) => s.id), ['matrix-qc'])
  assert.equal(turnUiFailedOut.turnUiHint, undefined)
})

test('unbound session (!workspaceId) creates <stateDir>/generative-session-sandboxes/<sessionId>, injects exact sandbox artifact directory in <turn_ui_hint>, and serves authored files end-to-end', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-turn-ui-unbound-'))
  t.after(async () => {
    await rm(root, { recursive: true, force: true })
  })
  const stateDir = join(root, 'state')
  await mkdir(stateDir, { recursive: true })

  const { createGenerativeArtifactsService } = await import('./generative-artifacts.mjs')
  const { createConfinedAssetsHandler } = await import('./confined-assets.mjs')
  const { extractArtifactTouchesFromPaths } = await import(
    '../../packages/workbench-protocols/src/generative-artifact-contract.mjs'
  )

  const mockLlm = createMockLlm(() =>
    JSON.stringify({
      modality: 'artifact',
      placement: 'stage',
      target: 'new',
      reasonCode: 'unbound_sim',
    }),
  )
  const ctx = {
    ...createMockCtx({ llm: mockLlm.llm }),
    workspaceRegistry: { get: () => undefined },
  }
  const artifactsService = createGenerativeArtifactsService(ctx, { stateDir })
  t.after(() => artifactsService.dispose())

  const service = createDynamicSkillMountingService(ctx, {
    stateDir,
    generativeArtifactsService: artifactsService,
    dynamicSkills: [],
    auditFile: join(root, 'audit-unbound.jsonl'),
  })

  const sessionId = 'sess-unbound-99'
  const mountRes = await service.mountForTurn({
    sessionId,
    turnKey: 'rpc-unbound-1',
    agentPreset: 'standard',
    prompt: '做一个阻尼弹簧振子相空间实时交互微应用',
  })
  assert.equal(mountRes.ok, true)
  assert.equal(mountRes.turnUiHint?.modality, 'artifact')

  const preStep = service.createPreStepHandler()
  const userMsg = {
    id: 'u-unbound-1',
    role: 'user',
    source: { kind: 'user', rpcId: 'rpc-unbound-1' },
    content: [{ type: 'text', text: '做一个阻尼弹簧振子相空间实时交互微应用' }],
  }
  const decision = await preStep(
    {
      agent: { id: sessionId, session: { id: sessionId } },
      messages: [userMsg],
      turn: 1,
      step: 1,
      signal: new AbortController().signal,
    },
    async () => ({ kind: 'enter', messages: [userMsg] }),
  )
  const hintMsg = decision.messages.find((m) => m.source?.kind === TURN_UI_HINT_SOURCE_KIND)
  assert.ok(hintMsg, 'Expected injected <turn_ui_hint> for unbound session')
  const hintText = hintMsg.content[0].text
  const expectedSandboxBase = join(stateDir, 'generative-session-sandboxes', sessionId, '.phytory', 'artifacts')
    .replace(/\\/g, '/')
  assert.ok(
    hintText.includes(`${expectedSandboxBase}/<artifactId>/`),
    `Expected <turn_ui_hint> to include unbound sandbox path "${expectedSandboxBase}/<artifactId>/", got:\n${hintText}`,
  )

  // Simulate native write tool writing directly to the hinted sandbox path
  const targetDir = join(stateDir, 'generative-session-sandboxes', sessionId, '.phytory', 'artifacts', 'spring-phase')
  await mkdir(targetDir, { recursive: true })
  const indexFile = join(targetDir, 'index.html')
  await writeFile(indexFile, '<!doctype html><html><body><canvas id="phase"></canvas></body></html>', 'utf8')

  const touches = extractArtifactTouchesFromPaths([indexFile])
  assert.deepEqual(touches, [
    {
      artifactId: 'spring-phase',
      files: ['index.html'],
      scopeId: `__session__:${sessionId}`,
      sessionId,
    },
  ])

  const inspected = await artifactsService.inspectArtifact({
    sessionId,
    artifactId: 'spring-phase',
  })
  assert.equal(inspected.ok, true)
  assert.equal(inspected.scopeId, `__session__:${sessionId}`)
  assert.equal(inspected.artifact.revision, 1)

  // Confined asset route serves the authored HTML with 200 (zero 404)
  const confinedHandler = createConfinedAssetsHandler(ctx, {
    resolveArtifactScopeRoot: (id) => artifactsService.resolveScopeRoot(id),
  })
  const { Readable } = await import('node:stream')
  const req = Readable.from([])
  req.method = 'GET'
  req.url = `/workspace-assets/${encodeURIComponent(`__session__:${sessionId}`)}/.phytory/artifacts/spring-phase/index.html`
  req.headers = { host: '127.0.0.1:3080', origin: 'null' }
  let resStatus = 0
  let resBody = ''
  await confinedHandler(req, {
    writeHead(s) {
      resStatus = s
    },
    end(b) {
      resBody = b ? Buffer.from(b).toString('utf8') : ''
    },
  })
  assert.equal(resStatus, 200)
  assert.match(resBody, /<canvas id="phase">/)
})

test('bound uninitialized external workspace routes Route B micro-apps to confined session sandbox (__session__:<sessionId>) with zero pollution in external directory (#297)', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-turn-ui-ext-uninit-'))
  t.after(async () => {
    await rm(root, { recursive: true, force: true })
  })
  const stateDir = join(root, 'state')
  const extDir = join(root, 'external-git-repo')
  await mkdir(stateDir, { recursive: true })
  await mkdir(extDir, { recursive: true })
  await writeFile(join(extDir, 'README.md'), '# User External Repo\n', 'utf8')

  const { readdir } = await import('node:fs/promises')
  const { createGenerativeArtifactsService } = await import('./generative-artifacts.mjs')
  const { initPhytoryWorkspace } = await import('./phytory-store.mjs')

  const mockLlm = createMockLlm(() =>
    JSON.stringify({
      modality: 'artifact',
      placement: 'stage',
      target: 'new',
      reasonCode: 'ext_uninit_sim',
    }),
  )
  const ctx = {
    ...createMockCtx({ llm: mockLlm.llm }),
    workspaceRegistry: {
      get: (id) => (id === 'ws-ext-uninit' ? { id: 'ws-ext-uninit', path: extDir } : undefined),
    },
  }
  const artifactsService = createGenerativeArtifactsService(ctx, { stateDir })
  t.after(() => artifactsService.dispose())

  const service = createDynamicSkillMountingService(ctx, {
    stateDir,
    generativeArtifactsService: artifactsService,
    dynamicSkills: [],
    auditFile: join(root, 'audit-ext.jsonl'),
  })

  const sessionId = 'sess-ext-uninit-1'
  const mountRes = await service.mountForTurn({
    sessionId,
    workspaceId: 'ws-ext-uninit',
    turnKey: 'rpc-ext-1',
    agentPreset: 'standard',
    prompt: '构建一个交互式动力学微应用',
  })
  assert.equal(mountRes.ok, true)
  assert.equal(mountRes.turnUiHint?.modality, 'artifact')

  const preStep = service.createPreStepHandler()
  const userMsg = {
    id: 'u-ext-1',
    role: 'user',
    source: { kind: 'user', rpcId: 'rpc-ext-1' },
    content: [{ type: 'text', text: '构建一个交互式动力学微应用' }],
  }
  const decision = await preStep(
    {
      agent: { id: sessionId, session: { id: sessionId, workspaceId: 'ws-ext-uninit' } },
      messages: [userMsg],
      turn: 1,
      step: 1,
      signal: new AbortController().signal,
    },
    async () => ({ kind: 'enter', messages: [userMsg] }),
  )
  const hintMsg = decision.messages.find((m) => m.source?.kind === TURN_UI_HINT_SOURCE_KIND)
  assert.ok(hintMsg, 'Expected injected <turn_ui_hint> for uninitialized external workspace')
  const hintText = hintMsg.content[0].text
  const expectedSandboxBase = join(stateDir, 'generative-session-sandboxes', sessionId, '.phytory', 'artifacts')
    .replace(/\\/g, '/')
  assert.ok(
    hintText.includes(`${expectedSandboxBase}/<artifactId>/`),
    `Expected uninitialized external workspace to route artifacts to session sandbox "${expectedSandboxBase}/<artifactId>/", got:\n${hintText}`,
  )
  assert.deepEqual(
    await readdir(extDir),
    ['README.md'],
    'Uninitialized external workspace must remain completely untouched with zero files and no .phytory/ directory',
  )

  // Once explicitly initialized, subsequent turns target workspace-local `.phytory/artifacts/<artifactId>/` directly.
  await initPhytoryWorkspace(extDir)
  const mountInitRes = await service.mountForTurn({
    sessionId,
    workspaceId: 'ws-ext-uninit',
    turnKey: 'rpc-ext-2',
    agentPreset: 'standard',
    prompt: '再构建一个交互式参数对比微应用',
  })
  assert.equal(mountInitRes.ok, true)
  const userMsg2 = {
    id: 'u-ext-2',
    role: 'user',
    source: { kind: 'user', rpcId: 'rpc-ext-2' },
    content: [{ type: 'text', text: '再构建一个交互式参数对比微应用' }],
  }
  const decision2 = await preStep(
    {
      agent: { id: sessionId, session: { id: sessionId, workspaceId: 'ws-ext-uninit' } },
      messages: [userMsg2],
      turn: 2,
      step: 1,
      signal: new AbortController().signal,
    },
    async () => ({ kind: 'enter', messages: [userMsg2] }),
  )
  const hintMsg2 = decision2.messages.find((m) => m.source?.kind === TURN_UI_HINT_SOURCE_KIND)
  assert.ok(hintMsg2)
  assert.ok(
    hintMsg2.content[0].text.includes('`.phytory/artifacts/<artifactId>/`'),
    `Expected initialized workspace to target workspace-local .phytory/artifacts, got:\n${hintMsg2.content[0].text}`,
  )
})

test('ADR-0037 T1 (#273): empty routableSkills preserves real driver & non-zero elapsed ms; explicit /skill splits methodology (0ms skip) vs research-action/custom (skip skill select, run Turn UI routing with citedStageViewId & fast decision config)', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-adr0037-t1-'))
  t.after(async () => {
    await rm(root, { recursive: true, force: true })
  })

  const skillDir = join(root, '.dsh', 'skills', 'stat-analysis')
  await mkdir(skillDir, { recursive: true })
  await writeFile(
    join(skillDir, 'SKILL.md'),
    '---\nname: stat-analysis\ndescription: Statistical hypothesis testing and exploratory plots.\n---\n\n# stat-analysis\n\nRun reproducible statistical analysis.\n',
    'utf8',
  )
  const dynamicSkills = [
    {
      name: 'stat-analysis',
      rootDir: root,
      path: '.dsh/skills/stat-analysis/SKILL.md',
      role: 'research-action',
      description: 'Statistical hypothesis testing and exploratory plots.',
      routeSummary: 'Statistical hypothesis testing and exploratory plots.',
      group: 'stats',
      groupLabel: '统计分析',
    },
    {
      name: 'custom-method-flow',
      rootDir: root,
      path: '.dsh/skills/stat-analysis/SKILL.md',
      role: 'methodology',
      description: 'Custom methodology workflow.',
      group: 'planning',
    },
  ]

  const seenDecisionTasks = []
  let seenSystemOneRequest = null

  const magpieMock = await startMockDecisionServer(t, async (record, res) => {
    if (record.method === 'GET' && record.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        data: [
          { id: 'router-fast', kind: 'decision', native_endpoints: ['/v1/decisions'] },
          { id: 'router-custom-model', kind: 'decision', native_endpoints: ['/v1/decisions'] },
        ],
      }))
      return
    }
    await new Promise((r) => setTimeout(r, 25))
    const parsedInput = JSON.parse(record.jsonBody.input)
    seenDecisionTasks.push({ task: parsedInput.task, model: record.jsonBody.model, input: parsedInput })
    const qNames = (record.jsonBody.questions ?? []).map((q) => q.name)
    assert.equal(qNames.includes('placement'), false, 'No placement question should be sent to Magpie')

    res.writeHead(200, { 'content-type': 'application/json' })
    if (parsedInput.task === 'phytory_turn_ui_routing') {
      const targetQ = (record.jsonBody.questions ?? []).find((q) => q.name === 'target_action')
      const firstChoice = targetQ?.choices?.[0]?.value ?? 'new'
      res.end(JSON.stringify({
        answers: [
          { name: 'modality', choice: 'phytory_ui' },
          ...(targetQ ? [{ name: 'target_action', choice: firstChoice }] : []),
        ],
      }))
      return
    }
    res.end(JSON.stringify({ answers: [] }))
  })

  const customSystemOneMock = await startMockDecisionServer(t, async (record, res) => {
    await new Promise((r) => setTimeout(r, 20))
    seenSystemOneRequest = record
    assert.equal(record.url, '/v1/systemone')
    assert.equal(Object.keys(record.jsonBody.questions).includes('placement'), false)
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({
      answers: {
        modality: { choice: 'artifact' },
        target_action: { choice: 'edit:cohort-boxplot' },
      },
    }))
  })

  // 1. Empty routableSkills workspace preserves real driver & non-zero elapsed ms
  const emptyService = createDynamicSkillMountingService(
    createMockCtx({ magpieBaseUrl: magpieMock.baseOrigin }),
    {
      dynamicSkills: [],
      auditFile: join(root, 'audit-empty.jsonl'),
    },
  )
  const emptyHandler = createDynamicSkillMountingHandler(
    createMockCtx({ magpieBaseUrl: magpieMock.baseOrigin }),
    {},
    emptyService,
  )

  const emptyHttpResp = await apiJson(emptyHandler, `/thoughtdag${DYNAMIC_SKILL_MOUNT_PATH}`, {
    method: 'POST',
    body: {
      sessionId: 'sess-empty-real',
      turnKey: 'rpc-empty-real',
      agentPreset: 'standard',
      prompt: '画一张队列箱线图探索差异',
      decisionModel: 'router-custom-model',
    },
  })
  assert.equal(emptyHttpResp.status, 200)
  assert.equal(emptyHttpResp.json.phase, 'none')
  assert.equal(emptyHttpResp.json.driver, 'decisions')
  assert.ok(
    emptyHttpResp.json.decisionDurationMs >= 15,
    `Expected real non-zero decisionDurationMs >= 15, got ${emptyHttpResp.json.decisionDurationMs}`,
  )
  assert.equal(emptyHttpResp.json.turnUiHint?.modality, 'phytory_ui')
  assert.equal(emptyHttpResp.json.turnUiHint?.placement, 'stage')
  assert.equal(seenDecisionTasks.at(-1)?.model, 'router-custom-model')

  // 2. Explicit /skill role split on service with dynamic skills
  const splitService = createDynamicSkillMountingService(
    createMockCtx({ magpieBaseUrl: magpieMock.baseOrigin }),
    {
      dynamicSkills,
      auditFile: join(root, 'audit-split.jsonl'),
    },
  )
  const splitHandler = createDynamicSkillMountingHandler(
    createMockCtx({ magpieBaseUrl: magpieMock.baseOrigin }),
    {},
    splitService,
  )

  const callsBeforeMethodology = magpieMock.requests.length

  // 2a. Methodology slash skills (/grill-me, /triage, /wayfinder, custom role: methodology) -> 0ms ZERO external calls
  for (const prompt of [
    '/grill-me 评估当前研究假设的边界',
    '/triage 收录一条新异常线索',
    '/wayfinder 建立跨会话探索地图',
    '/custom-method-flow 走自定义方法论流程',
  ]) {
    const methRes = await splitService.mountForTurn({
      agentPreset: 'standard',
      prompt,
      activeStageViews: [{ viewId: 'cohort-boxplot', title: '箱线图', surface: 'phytory_ui' }],
    })
    assert.equal(methRes.routeKind, 'explicit_slash', prompt)
    assert.equal(methRes.driver, 'local', prompt)
    assert.equal(methRes.decisionDurationMs, 0, prompt)
    assert.equal(methRes.turnUiHint, undefined, prompt)
  }
  assert.equal(
    magpieMock.requests.length,
    callsBeforeMethodology,
    'Methodology explicit /skill invocations must make ZERO external decision calls',
  )

  // 2b. Explicit research-action /stat-analysis -> skips Stage-1/Stage-2 skill selection, loads directly, AND runs Turn UI routing with citedStageViewId ranked first!
  const tasksBeforeStat = seenDecisionTasks.length
  const statResp = await apiJson(splitHandler, `/thoughtdag${DYNAMIC_SKILL_MOUNT_PATH}`, {
    method: 'POST',
    body: {
      sessionId: 'sess-stat-1',
      turnKey: 'rpc-stat-1',
      agentPreset: 'standard',
      prompt: '/stat-analysis 对引用视图补做 Kruskal-Wallis 检验并更新交互图表',
      activeStageViews: [
        { viewId: 'other-view', title: '其他视图', surface: 'phytory_ui', focused: true },
        { viewId: 'cohort-boxplot', title: '分组箱线图', surface: 'phytory_ui' },
      ],
      focusedStageViewId: 'other-view',
      citedStageViewId: 'cohort-boxplot',
    },
  })
  assert.equal(statResp.status, 200)
  assert.equal(statResp.json.routeKind, 'explicit_slash')
  assert.equal(statResp.json.phase, 'mounted')
  assert.deepEqual(statResp.json.mountedSkills.map((s) => s.id), ['stat-analysis'])
  assert.equal(statResp.json.driver, 'decisions')
  assert.ok(statResp.json.decisionDurationMs >= 15)
  assert.deepEqual(statResp.json.turnUiHint, {
    modality: 'phytory_ui',
    placement: 'stage',
    target: { mode: 'edit', viewId: 'cohort-boxplot' },
    reasonCode: 'ok',
  })
  const statTasks = seenDecisionTasks.slice(tasksBeforeStat).map((x) => x.task)
  assert.deepEqual(
    statTasks,
    ['phytory_turn_ui_routing'],
    'Explicit research-action /skill must skip Stage-1/Stage-2 skill recall and run ONLY Turn UI routing',
  )

  // Pre-step injects BOTH <skill_content> AND <turn_ui_hint> from staged explicit /stat-analysis result
  const preStep = splitService.createPreStepHandler()
  const statUserMsg = {
    id: 'u-stat-1',
    role: 'user',
    source: { kind: 'user', rpcId: 'rpc-stat-1' },
    content: [{ type: 'text', text: '/stat-analysis 对引用视图补做 Kruskal-Wallis 检验并更新交互图表' }],
  }
  const preStepDecision = await preStep(
    {
      agent: { id: 'sess-stat-1', session: { id: 'sess-stat-1' } },
      messages: [statUserMsg],
      turn: 1,
      step: 1,
      signal: new AbortController().signal,
    },
    async () => ({ kind: 'enter', messages: [statUserMsg] }),
  )
  assert.equal(preStepDecision.messages.some((m) => m.source?.kind === 'skill-invocation' && m.source?.name === 'stat-analysis'), true)
  assert.equal(preStepDecision.messages.some((m) => m.source?.kind === TURN_UI_HINT_SOURCE_KIND), true)

  // 2c. Explicit custom/external /custom-viz-tool (not in dynamicSkills) with custom_systemone config pass-through
  const customResp = await apiJson(splitHandler, `/thoughtdag${DYNAMIC_SKILL_MOUNT_PATH}`, {
    method: 'POST',
    body: {
      sessionId: 'sess-custom-1',
      turnKey: 'rpc-custom-1',
      agentPreset: 'standard',
      prompt: '/custom-viz-tool 把箱线图升级成交互仿真微应用',
      activeStageViews: [
        { viewId: 'cohort-boxplot', title: '分组箱线图', surface: 'phytory_ui' },
      ],
      citedStageViewId: 'cohort-boxplot',
      strategy: 'custom_systemone',
      customEndpoint: customSystemOneMock.baseOrigin,
      decisionModel: 'lan-clef-v2',
    },
  })
  assert.equal(customResp.status, 200)
  assert.equal(customResp.json.routeKind, 'explicit_slash')
  assert.equal(customResp.json.phase, 'skipped')
  assert.equal(customResp.json.reasonCode, 'explicit_slash_passthrough')
  assert.equal(customResp.json.driver, 'systemone')
  assert.ok(customResp.json.decisionDurationMs >= 10)
  assert.deepEqual(customResp.json.turnUiHint, {
    modality: 'artifact',
    placement: 'stage',
    target: { mode: 'edit', viewId: 'cohort-boxplot' },
    reasonCode: 'ok',
  })
  assert.equal(seenSystemOneRequest?.jsonBody?.model, 'lan-clef-v2')
  assert.equal(Object.keys(seenSystemOneRequest?.jsonBody?.questions?.target_action?.criteria ?? {})[0], 'edit:cohort-boxplot')

  // 3. Fast decision config strategy: 'magpie_only' when Magpie unconfigured does NOT call ctx.llm
  let llmCallsUnderMagpieOnly = 0
  const fallbackLlm = createMockLlm(() => {
    llmCallsUnderMagpieOnly += 1
    return JSON.stringify({ modality: 'prose', target: 'new', reasonCode: 'ok' })
  })
  const magpieOnlyService = createDynamicSkillMountingService(
    createMockCtx({ llm: fallbackLlm.llm }),
    { dynamicSkills: [], auditFile: join(root, 'audit-mo.jsonl') },
  )
  const moRes = await magpieOnlyService.mountForTurn({
    agentPreset: 'standard',
    prompt: '生成交互式相关性热图',
    strategy: 'magpie_only',
  })
  assert.equal(moRes.ok, true)
  assert.equal(moRes.driver, 'local')
  assert.equal(moRes.decisionDurationMs, 0)
  assert.equal(moRes.turnUiHint, undefined)
  assert.equal(llmCallsUnderMagpieOnly, 0, 'strategy=magpie_only must never call ctx.llm fallback')

  // 4. Invalid citedStageViewId rejected with HTTP 400
  const badCitedResp = await apiJson(splitHandler, `/thoughtdag${DYNAMIC_SKILL_MOUNT_PATH}`, {
    method: 'POST',
    body: {
      agentPreset: 'standard',
      prompt: 'test',
      citedStageViewId: 12345,
    },
  })
  assert.equal(badCitedResp.status, 400)
})
