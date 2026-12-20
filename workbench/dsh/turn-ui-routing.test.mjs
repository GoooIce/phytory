import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { access, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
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
    const service = createDynamicSkillMountingService(ctx, { createUserMessage })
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
      assert.equal(mountResp.json.phase, 'skipped')
      assert.deepEqual(mountResp.json.mountedSkills, [])
      assert.equal(mountResp.json.driver, 'decisions')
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

      const userMsgs = stepDecision.messages.filter((m) => m.source?.kind === 'user')
      assert.equal(userMsgs.length, 1)
      assert.equal(userMsgs[0].content[0].text, scenario.prompt)
      assert.equal(stepDecision.messages.some((m) => m.source?.kind === 'skill-invocation'), false)

      const uiHints = stepDecision.messages.filter((m) => m.source?.kind === TURN_UI_HINT_SOURCE_KIND)
      assert.equal(uiHints.length, 1)
      const hintText = uiHints[0].content[0].text
      assert.match(hintText, new RegExp(`modality="${scenario.expectedModality}"`))
      assert.ok(hintText.includes(scenario.expectedTargetAttr), `Expected ${scenario.expectedTargetAttr} in:\n${hintText}`)
      if (scenario.turn === 4) {
        assert.match(hintText, /\.phytory\/artifacts\/flow-sim\//)
      }

      const currentSystemPrompt = renderPrompt(await ctx.systemPrompt.assemble())
      assert.equal(
        Buffer.compare(Buffer.from(currentSystemPrompt, 'utf8'), Buffer.from(baselineSystemPrompt, 'utf8')),
        0,
        `systemPrompt bytes mutated on turn ${scenario.turn}`,
      )
    }
  },
)

test('Turn UI Routing runs silently on local Magpie only, skips in 0ms without Magpie (even when ctx.llm is present), never invokes skill recall, ignores retired overrides, and fails open on timeout', async (t) => {
  // 1. Without Magpie (with ctx.llm present) -> 0ms skip, ZERO ctx.llm calls
  let llmCalls = 0
  const mockLlm = createMockLlm(() => {
    llmCalls += 1
    return JSON.stringify({
      modality: 'artifact',
      placement: 'stage',
      target: 'new',
      reasonCode: 'must_not_run',
    })
  })
  const noMagpieService = createDynamicSkillMountingService(
    createMockCtx({ llm: mockLlm.llm }),
    {},
  )
  const noMagpieStart = Date.now()
  const noMagpieRes = await noMagpieService.mountForTurn({
    agentPreset: 'standard',
    prompt: '请画一张队列分布对比图',
    activeStageViews: [{ viewId: 'cohort-qc', title: '质控总览', surface: 'phytory_ui' }],
  })
  assert.ok(Date.now() - noMagpieStart < 50)
  assert.equal(noMagpieRes.ok, true)
  assert.equal(noMagpieRes.phase, 'skipped')
  assert.equal(noMagpieRes.driver, 'local')
  assert.equal(noMagpieRes.decisionDurationMs, 0)
  assert.equal(noMagpieRes.reasonCode, 'magpie_not_configured')
  assert.equal(noMagpieRes.turnUiHint, undefined)
  assert.equal(llmCalls, 0, 'ctx.llm must NEVER be called when Magpie is unconfigured')

  // 2. With Magpie configured: runs Turn UI routing only, never skill recall, and fails open on timeout without calling ctx.llm
  let behavior = 'ok'
  const seenTasks = []
  const mock = await startMockDecisionServer(t, async (record, res) => {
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
    if (behavior === 'timeout') {
      await new Promise((r) => setTimeout(r, 350))
      if (!res.writableEnded) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ answers: [] }))
      }
      return
    }
    await new Promise((r) => setTimeout(r, 20))
    const parsed = JSON.parse(record.jsonBody.input)
    seenTasks.push({ task: parsed.task, model: record.jsonBody.model })
    const targetQ = (record.jsonBody.questions ?? []).find((q) => q.name === 'target_action')
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({
      answers: [
        { name: 'modality', choice: 'phytory_ui' },
        ...(targetQ ? [{ name: 'target_action', choice: targetQ.choices?.[0]?.value ?? 'new' }] : []),
      ],
    }))
  })

  const customSystemOneMock = await startMockDecisionServer(t, (_record, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ answers: { modality: { choice: 'artifact' } } }))
  })

  const service = createDynamicSkillMountingService(
    createMockCtx({ magpieBaseUrl: mock.baseOrigin, llm: mockLlm.llm }),
    {
      turnUiTimeoutMs: 140,
      totalTimeoutMs: 200,
    },
  )
  const handler = createDynamicSkillMountingHandler(
    createMockCtx({ magpieBaseUrl: mock.baseOrigin, llm: mockLlm.llm }),
    {},
    service,
  )

  // Methodology /slash and greetings bypass in 0ms with ZERO HTTP requests
  for (const prompt of ['/grill-me 评估边界', '/triage 收录线索', '/wayfinder 探索地图', '好的，谢谢']) {
    const out = await service.mountForTurn({
      agentPreset: 'standard',
      prompt,
      activeStageViews: [{ viewId: 'cohort-qc', title: '质控总览', surface: 'phytory_ui' }],
    })
    assert.equal(out.phase, 'skipped', prompt)
    assert.equal(out.driver, 'local', prompt)
    assert.equal(out.decisionDurationMs, 0, prompt)
    assert.equal(out.turnUiHint, undefined, prompt)
  }
  assert.equal(mock.requests.length, 0)

  // Substantive prompt runs Turn UI routing with real elapsed ms and ranks citedStageViewId first
  const okResp = await apiJson(handler, `/thoughtdag${DYNAMIC_SKILL_MOUNT_PATH}`, {
    method: 'POST',
    body: {
      sessionId: 'sess-par-1',
      turnKey: 'rpc-par-1',
      agentPreset: 'standard',
      prompt: '把引用箱线图改成按批次分组对比',
      activeStageViews: [
        { viewId: 'other-view', title: '其他视图', surface: 'phytory_ui', focused: true },
        { viewId: 'cohort-boxplot', title: '分组箱线图', surface: 'phytory_ui' },
      ],
      focusedStageViewId: 'other-view',
      citedStageViewId: 'cohort-boxplot',
      decisionModel: 'router-custom-model',
      strategy: 'custom_systemone',
      customEndpoint: customSystemOneMock.baseOrigin,
      fallbackModelOverride: { provider: 'deepseek', model: 'deepseek-chat' },
    },
  })
  assert.equal(okResp.status, 200)
  assert.equal(okResp.json.phase, 'skipped')
  assert.equal(okResp.json.driver, 'decisions')
  assert.deepEqual(okResp.json.mountedSkills, [])
  assert.ok(okResp.json.decisionDurationMs >= 15)
  assert.deepEqual(okResp.json.turnUiHint, {
    modality: 'phytory_ui',
    placement: 'stage',
    target: { mode: 'edit', viewId: 'cohort-boxplot' },
    reasonCode: 'ok',
  })
  assert.deepEqual(seenTasks, [{ task: 'phytory_turn_ui_routing', model: 'router-custom-model' }])
  assert.equal(customSystemOneMock.requests.length, 0, 'retired customEndpoint must be ignored')
  assert.equal(llmCalls, 0)

  // Timeout fails open cleanly without calling ctx.llm
  behavior = 'timeout'
  const toStart = Date.now()
  const toRes = await service.mountForTurn({
    sessionId: 'sess-par-1',
    turnKey: 'rpc-par-2',
    agentPreset: 'standard',
    prompt: '构建三维网格热力场可视化',
  })
  assert.ok(Date.now() - toStart < 1000)
  assert.equal(toRes.ok, true)
  assert.equal(toRes.phase, 'skipped')
  assert.equal(toRes.driver, 'fallback')
  assert.equal(toRes.turnUiHint, undefined)
  assert.equal(llmCalls, 0, 'Magpie timeout must NEVER fall back to ctx.llm')

  // Invalid citedStageViewId rejected with HTTP 400
  const badCitedResp = await apiJson(handler, `/thoughtdag${DYNAMIC_SKILL_MOUNT_PATH}`, {
    method: 'POST',
    body: {
      agentPreset: 'standard',
      prompt: 'test',
      citedStageViewId: 12345,
    },
  })
  assert.equal(badCitedResp.status, 400)
})

test('unbound session (!workspaceId) provisions <stateDir>/generative-session-sandboxes/<sessionId> even without Magpie (0 LLM calls), and injects sandbox path in <turn_ui_hint> when local Magpie is available', async (t) => {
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

  let llmCalls = 0
  const mockLlm = createMockLlm(() => {
    llmCalls += 1
    return JSON.stringify({ modality: 'artifact', placement: 'stage', target: 'new', reasonCode: 'must_not_run' })
  })

  // 1. Without Magpie: sandbox root IS provisioned, zero ctx.llm calls, zero turnUiHint
  const noMagpieCtx = {
    ...createMockCtx({ llm: mockLlm.llm }),
    workspaceRegistry: { get: () => undefined },
  }
  const noMagpieArtifacts = createGenerativeArtifactsService(noMagpieCtx, { stateDir })
  t.after(() => noMagpieArtifacts.dispose())
  const noMagpieService = createDynamicSkillMountingService(noMagpieCtx, {
    stateDir,
    generativeArtifactsService: noMagpieArtifacts,
  })
  const noMagpieSessionId = 'sess-unbound-nomagpie'
  const noMagpieRes = await noMagpieService.mountForTurn({
    sessionId: noMagpieSessionId,
    turnKey: 'rpc-unbound-0',
    agentPreset: 'standard',
    prompt: '做一个阻尼弹簧振子相空间实时交互微应用',
  })
  assert.equal(noMagpieRes.ok, true)
  assert.equal(noMagpieRes.phase, 'skipped')
  assert.equal(noMagpieRes.driver, 'local')
  assert.equal(noMagpieRes.decisionDurationMs, 0)
  assert.equal(noMagpieRes.turnUiHint, undefined)
  assert.equal(llmCalls, 0)
  await access(join(stateDir, 'generative-session-sandboxes', noMagpieSessionId, '.phytory', 'artifacts'))

  // 2. With local Magpie: injects exact sandbox path in <turn_ui_hint> and serves authored files end-to-end
  const magpieMock = await startMockDecisionServer(t, (record, res) => {
    if (record.method === 'GET' && record.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        data: [{ id: 'router-fast', kind: 'decision', native_endpoints: ['/v1/decisions'] }],
      }))
      return
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({
      answers: [{ name: 'modality', choice: 'artifact' }],
    }))
  })
  const ctx = {
    ...createMockCtx({ magpieBaseUrl: magpieMock.baseOrigin, llm: mockLlm.llm }),
    workspaceRegistry: { get: () => undefined },
  }
  const artifactsService = createGenerativeArtifactsService(ctx, { stateDir })
  t.after(() => artifactsService.dispose())
  const service = createDynamicSkillMountingService(ctx, {
    stateDir,
    generativeArtifactsService: artifactsService,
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
  assert.equal(llmCalls, 0)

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

test('bound uninitialized external workspace routes Route B micro-apps to confined session sandbox (__session__:<sessionId>) via local Magpie with zero pollution in external directory (#297)', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-turn-ui-ext-uninit-'))
  t.after(async () => {
    await rm(root, { recursive: true, force: true })
  })
  const stateDir = join(root, 'state')
  const extDir = join(root, 'external-git-repo')
  await mkdir(stateDir, { recursive: true })
  await mkdir(extDir, { recursive: true })
  await writeFile(join(extDir, 'README.md'), '# User External Repo\n', 'utf8')

  const { createGenerativeArtifactsService } = await import('./generative-artifacts.mjs')
  const { initPhytoryWorkspace } = await import('./phytory-store.mjs')

  const magpieMock = await startMockDecisionServer(t, (record, res) => {
    if (record.method === 'GET' && record.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        data: [{ id: 'router-fast', kind: 'decision', native_endpoints: ['/v1/decisions'] }],
      }))
      return
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({
      answers: [{ name: 'modality', choice: 'artifact' }],
    }))
  })

  const ctx = {
    ...createMockCtx({ magpieBaseUrl: magpieMock.baseOrigin }),
    workspaceRegistry: {
      get: (id) => (id === 'ws-ext-uninit' ? { id: 'ws-ext-uninit', path: extDir } : undefined),
    },
  }
  const artifactsService = createGenerativeArtifactsService(ctx, { stateDir })
  t.after(() => artifactsService.dispose())

  const service = createDynamicSkillMountingService(ctx, {
    stateDir,
    generativeArtifactsService: artifactsService,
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
  assert.deepEqual(await readdir(extDir), ['README.md'])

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
