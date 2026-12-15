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
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ answers: nextRouteAnswers }))
    })

    const ctx = new Context()
    t.after(async () => {
      await ctx.fiber.dispose()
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
