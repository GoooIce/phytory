import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { access, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { locateDshPackageJson } from '../../packages/workbench-protocols/src/host-runtime-env.mjs'
import { TURN_UI_HINT_SOURCE_KIND } from '../../packages/workbench-protocols/src/turn-ui-routing-contract.mjs'
import {
  DYNAMIC_SKILL_MODELS_PATH,
  DYNAMIC_SKILL_MOUNT_PATH,
  createDynamicSkillMountingFetchHandler,
  createDynamicSkillMountingHandler,
  createDynamicSkillMountingService,
  registerDynamicSkillMounting,
} from './dynamic-skill-mounting.mjs'
import * as dynamicSkillMountingModule from './dynamic-skill-mounting.mjs'
import { apiJson, createMockLlm, makeFetchReq } from './test-host.mjs'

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
        receivedAt: Date.now(),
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

function createMockCtx({ magpieBaseUrl = null, apiKey = null, llm = null, skills = null } = {}) {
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
  if (skills) {
    services.set('skills', skills)
  }
  return {
    get(name) {
      return services.get(name)
    },
  }
}

test('Pre-turn router skips greetings and methodology /skill in 0ms, never mounts or scans skills, skips in 0ms without Magpie even when ctx.llm is present, and ignores retired customEndpoint / fallbackModelOverride', async (t) => {
  const mockMagpie = await startMockDecisionServer(t, (_req, res) => {
    res.writeHead(500, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: 'simulated gateway error' }))
  })

  const customSystemOneServer = await startMockDecisionServer(t, (_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ answers: { modality: { choice: 'artifact' } } }))
  })

  let llmCalls = 0
  const { llm } = createMockLlm(() => {
    llmCalls += 1
    return JSON.stringify({ modality: 'artifact', target: 'new', reasonCode: 'should_never_run' })
  })

  let skillListCalls = 0
  let skillGetCalls = 0
  let skillInvalidateCalls = 0
  const poisonSkills = {
    async list() {
      skillListCalls += 1
      return [{ name: 'neutral-skill-001', description: 'Should not be scanned' }]
    },
    async get() {
      skillGetCalls += 1
      return { name: 'neutral-skill-001', content: '# Should not be loaded' }
    },
    invalidate() {
      skillInvalidateCalls += 1
    },
  }

  // 1. Without Magpie (even with ctx.llm + activeStageViews + customEndpoint + fallbackModelOverride)
  const noMagpieService = createDynamicSkillMountingService(
    createMockCtx({ llm, skills: poisonSkills }),
    {
      dynamicSkills: [
        {
          name: 'neutral-skill-001',
          role: 'research-action',
          description: 'Retired dynamic skill input',
          content: '# Retired',
        },
      ],
    },
  )

  for (const preset of ['standard', 'ptc', 'minimal', 'cordis']) {
    for (const ack of ['好的', '继续', '谢谢', '收到', 'ok', 'thanks', 'got it']) {
      const ackRes = await noMagpieService.mountForTurn({ agentPreset: preset, prompt: ack })
      assert.equal(ackRes.phase, 'skipped', `${preset} ack ${ack}`)
      assert.equal(ackRes.routeKind, 'local_skip', `${preset} ack ${ack}`)
      assert.equal(ackRes.driver, 'local', `${preset} ack ${ack}`)
      assert.equal(ackRes.decisionDurationMs, 0)
      assert.deepEqual(ackRes.mountedSkills, [])
    }
  }

  const startFree = Date.now()
  const freeNoMagpie = await noMagpieService.mountForTurn({
    agentPreset: 'standard',
    prompt: 'Analyze cohort variance and build an interactive boxplot',
    activeStageViews: [{ viewId: 'cohort-box', title: '箱线图', surface: 'phytory_ui' }],
    strategy: 'custom_systemone',
    customEndpoint: customSystemOneServer.baseOrigin,
    fallbackModelOverride: { provider: 'deepseek', model: 'deepseek-chat' },
  })
  assert.ok(Date.now() - startFree < 50, 'no-Magpie turn must skip immediately')
  assert.equal(freeNoMagpie.ok, true)
  assert.equal(freeNoMagpie.phase, 'skipped')
  assert.equal(freeNoMagpie.routeKind, 'local_skip')
  assert.equal(freeNoMagpie.driver, 'local')
  assert.equal(freeNoMagpie.reasonCode, 'magpie_not_configured')
  assert.equal(freeNoMagpie.decisionDurationMs, 0)
  assert.deepEqual(freeNoMagpie.mountedSkills, [])
  assert.equal(freeNoMagpie.turnUiHint, undefined)
  assert.equal(llmCalls, 0, 'ctx.llm must NEVER be called when Magpie is absent')
  assert.equal(customSystemOneServer.requests.length, 0, 'customEndpoint must be ignored')
  assert.equal(skillListCalls, 0, 'pre-turn router must never scan ctx.skills')
  assert.equal(skillGetCalls, 0, 'pre-turn router must never load skills')
  assert.equal(skillInvalidateCalls, 0, 'pre-turn router must never invalidate ctx.skills')

  // 2. With Magpie configured (failing with HTTP 500): greetings & methodology /skill skip in 0ms;
  //    explicit non-methodology /<name> skips skill mounting and runs Turn UI routing fail-open (ZERO llm calls)
  const magpieService = createDynamicSkillMountingService(
    createMockCtx({ magpieBaseUrl: mockMagpie.baseOrigin, apiKey: 'sk-secret-do-not-log', llm, skills: poisonSkills }),
    {},
  )

  const methodologySlash = await magpieService.mountForTurn({
    agentPreset: 'standard',
    prompt: '/triage inspect incoming issue',
  })
  assert.equal(methodologySlash.phase, 'skipped')
  assert.equal(methodologySlash.routeKind, 'explicit_slash')
  assert.equal(methodologySlash.driver, 'local')
  assert.equal(methodologySlash.decisionDurationMs, 0)
  assert.equal(methodologySlash.reasonCode, 'explicit_slash_passthrough')
  assert.deepEqual(methodologySlash.mountedSkills, [])
  assert.equal(mockMagpie.requests.length, 0, 'Methodology /skill must make ZERO external HTTP calls')

  const researchSlash = await magpieService.mountForTurn({
    agentPreset: 'standard',
    prompt: '/neutral-skill-001 please inspect this table',
    strategy: 'custom_systemone',
    customEndpoint: customSystemOneServer.baseOrigin,
    fallbackModelOverride: { provider: 'deepseek', model: 'deepseek-chat' },
  })
  assert.equal(researchSlash.phase, 'skipped')
  assert.equal(researchSlash.routeKind, 'explicit_slash')
  assert.equal(researchSlash.driver, 'fallback')
  assert.deepEqual(researchSlash.mountedSkills, [])
  assert.equal(researchSlash.turnUiHint, undefined)
  assert.equal(llmCalls, 0, 'Magpie 500 must NEVER fall back to ctx.llm')
  assert.equal(customSystemOneServer.requests.length, 0, 'customEndpoint must be ignored even with Magpie failing')
  assert.equal(
    mockMagpie.requests.some((r) => r.rawBody.includes('phytory_dynamic_skill_stage')),
    false,
    'Pre-turn router must NEVER invoke Stage-1/Stage-2 skill selection',
  )
  assert.equal(skillListCalls, 0)
  assert.equal(skillGetCalls, 0)
  assert.equal(skillInvalidateCalls, 0)
})

test('HTTP routes POST /thoughtdag/api/domain-skills/mount & GET /models enforce origin fence, probe Magpie decision models, retire /audit with 404, ignore retired overrides, and stage <turn_ui_hint> only across Canvas, brand-new Session, and headless turns', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-preturn-http-'))
  t.after(async () => {
    await rm(root, { recursive: true, force: true })
  })

  let decisionCalls = 0
  const seenTasks = []
  const mock = await startMockDecisionServer(t, async (record, res) => {
    if (record.method === 'GET' && record.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        data: [{ id: 'router-fast', kind: 'decision', native_endpoints: ['/v1/decisions'] }],
      }))
      return
    }
    decisionCalls += 1
    const parsedInput = JSON.parse(record.jsonBody.input)
    seenTasks.push(parsedInput.task)
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({
      answers: [
        { name: 'modality', choice: 'phytory_ui' },
      ],
    }))
  })

  let llmCalls = 0
  const { llm } = createMockLlm(() => {
    llmCalls += 1
    return JSON.stringify({ modality: 'prose', target: 'new', reasonCode: 'bad_fallback' })
  })

  const listeners = []
  const ctx = {
    ...createMockCtx({ magpieBaseUrl: mock.baseOrigin, llm }),
    on(event, fn, options) {
      listeners.push({ event, fn, options })
      return () => {}
    },
  }
  const service = createDynamicSkillMountingService(ctx, {})
  const nodeHandler = createDynamicSkillMountingHandler(ctx, {}, service)
  const fetchHandler = createDynamicSkillMountingFetchHandler(ctx, {}, service)
  registerDynamicSkillMounting(ctx, {})
  const preStepHook = listeners.find((l) => l.event === 'agent/pre-step')
  assert.ok(preStepHook, 'registerDynamicSkillMounting must register agent/pre-step hook on host ctx')

  // Cross-site request blocked & malformed bodies rejected
  const forbidden = await apiJson(
    nodeHandler,
    `/thoughtdag${DYNAMIC_SKILL_MOUNT_PATH}`,
    {
      method: 'POST',
      body: { agentPreset: 'standard', prompt: 'test' },
      headers: { origin: 'https://evil.example' },
    },
  )
  assert.equal(forbidden.status, 403)

  const forbiddenFetch = await fetchHandler(
    makeFetchReq('POST', DYNAMIC_SKILL_MOUNT_PATH, { agentPreset: 'standard', prompt: 'test' }, {
      'sec-fetch-site': 'cross-site',
    }),
  )
  assert.equal(forbiddenFetch.status, 403)

  assert.equal((await fetchHandler(makeFetchReq('POST', `http://evil.example${DYNAMIC_SKILL_MOUNT_PATH}`, { prompt: 'x' }))).status, 403)
  assert.equal((await fetchHandler(makeFetchReq('POST', DYNAMIC_SKILL_MOUNT_PATH, { prompt: 'x' }, { origin: 'https://evil.example' }))).status, 403)
  assert.equal((await fetchHandler(makeFetchReq('GET', DYNAMIC_SKILL_MOUNT_PATH))).status, 405)
  assert.equal((await fetchHandler(makeFetchReq('POST', DYNAMIC_SKILL_MOUNT_PATH, '{"__proto__":{"polluted":true}}'))).status, 400)
  assert.equal((await fetchHandler(makeFetchReq('POST', DYNAMIC_SKILL_MOUNT_PATH, '{"nested":{"constructor":{}}}'))).status, 400)

  let streamCancelCalled = false
  const oversizedFetchStream = new ReadableStream({
    pull(controller) {
      controller.enqueue(new TextEncoder().encode('x'.repeat(32 * 1024)))
    },
    cancel() {
      streamCancelCalled = true
    },
  })
  const oversizedFetchRes = await fetchHandler(new Request(`http://127.0.0.1:3080${DYNAMIC_SKILL_MOUNT_PATH}`, {
    method: 'POST',
    body: oversizedFetchStream,
    duplex: 'half',
  }))
  assert.equal(oversizedFetchRes.status, 413)
  assert.equal(streamCancelCalled, true, 'pre-turn router Fetch route must cancel oversized streams')

  // 1) Canvas turn under standard preset: POST /mount -> agent/pre-step consumes staged <turn_ui_hint> once
  const originalPrompt = 'Check table structure and plot cohort distributions'
  const mountRes = await apiJson(
    nodeHandler,
    `/thoughtdag${DYNAMIC_SKILL_MOUNT_PATH}`,
    {
      method: 'POST',
      body: {
        sessionId: 'sess-http-1',
        turnKey: 'rpc-http-1',
        agentPreset: 'standard',
        prompt: originalPrompt,
      },
    },
  )
  assert.equal(mountRes.status, 200)
  assert.equal(mountRes.json.ok, true)
  assert.equal(mountRes.json.phase, 'skipped')
  assert.equal(mountRes.json.driver, 'decisions')
  assert.deepEqual(mountRes.json.mountedSkills, [])
  assert.equal(mountRes.json.turnUiHint?.modality, 'phytory_ui')
  assert.equal(typeof mountRes.json.injectionToken, 'string')
  assert.equal(JSON.stringify(mountRes.json).includes(originalPrompt), false)
  assert.equal(decisionCalls, 1, 'Only Turn UI routing ran once')
  assert.deepEqual(seenTasks, ['phytory_turn_ui_routing'])

  const preStepHandler = service.createPreStepHandler()
  const originalUserMsg = Object.freeze({
    id: 'u-1',
    role: 'user',
    source: Object.freeze({ kind: 'user', rpcId: 'rpc-http-1' }),
    content: Object.freeze([Object.freeze({ type: 'text', text: originalPrompt })]),
  })

  const preStepOut = await preStepHandler(
    {
      agent: { id: 'sess-http-1', session: { id: 'sess-http-1' } },
      messages: [originalUserMsg],
      turn: 1,
      step: 1,
      signal: new AbortController().signal,
    },
    async () => ({ kind: 'enter', messages: [originalUserMsg] }),
  )

  assert.equal(decisionCalls, 1, 'staged turn must NOT double-decide in agent/pre-step')
  assert.equal(preStepOut.kind, 'enter')
  assert.equal(preStepOut.messages[0], originalUserMsg)
  assert.equal(preStepOut.messages[0].content[0].text, originalPrompt)

  const injected = preStepOut.messages.slice(1)
  assert.equal(injected.length, 1, 'Only <turn_ui_hint> may be injected, never <skill_content>')
  assert.equal(injected[0].source.kind, TURN_UI_HINT_SOURCE_KIND)
  assert.match(injected[0].content[0].text, /<turn_ui_hint /)

  // Step 2 (tool-use continuation with NO user message) must NOT inject or call Magpie
  const step2Out = await preStepHandler(
    {
      agent: { id: 'sess-http-1', session: { id: 'sess-http-1' } },
      messages: [],
      turn: 1,
      step: 2,
      signal: new AbortController().signal,
    },
    async () => ({ kind: 'enter', messages: [] }),
  )
  assert.deepEqual(step2Out.messages, [])
  assert.equal(decisionCalls, 1)

  // 2) Brand-new Session turn: POST /mount BEFORE sessionId exists
  const sessionPrompt = 'Run brand-new session structured synthesis on beta cohort'
  const sessionMountRes = await apiJson(nodeHandler, `/thoughtdag${DYNAMIC_SKILL_MOUNT_PATH}`, {
    method: 'POST',
    body: {
      agentPreset: 'ptc',
      prompt: sessionPrompt,
    },
  })
  assert.equal(sessionMountRes.status, 200)
  assert.equal(sessionMountRes.json.phase, 'skipped')
  assert.deepEqual(sessionMountRes.json.mountedSkills, [])
  assert.equal(decisionCalls, 2)

  const sessionUserMsg = Object.freeze({
    id: 'u-session-1',
    role: 'user',
    source: Object.freeze({ kind: 'user', rpcId: 'rpc-session-fresh-42' }),
    content: Object.freeze([Object.freeze({ type: 'text', text: sessionPrompt })]),
  })
  const sessionPreStep = await preStepHandler(
    {
      agent: { id: 'sess-brand-new-42', agentPreset: 'ptc', session: { id: 'sess-brand-new-42' } },
      messages: [sessionUserMsg],
      signal: new AbortController().signal,
    },
    async () => ({ kind: 'enter', messages: [sessionUserMsg] }),
  )
  assert.equal(decisionCalls, 2, 'Brand-new Session turn must consume staged entry with ZERO re-deciding')
  assert.equal(sessionPreStep.messages.length, 2)
  assert.equal(sessionPreStep.messages[1].source.kind, TURN_UI_HINT_SOURCE_KIND)
  assert.equal(service.stagedCount(), 0)

  // 3) Direct headless Turn (without prior POST /mount) injects <turn_ui_hint> only
  const turn3Prompt = 'Analyze another dataset directly without pre-staging'
  const turn3UserMsg = Object.freeze({
    id: 'u-3',
    role: 'user',
    source: Object.freeze({ kind: 'user', rpcId: 'rpc-http-3' }),
    content: Object.freeze([Object.freeze({ type: 'text', text: turn3Prompt })]),
  })
  const turn3Out = await preStepHandler(
    {
      agent: { id: 'sess-http-1', session: { id: 'sess-http-1' } },
      messages: [turn3UserMsg],
      turn: 3,
      step: 1,
      signal: new AbortController().signal,
    },
    async () => ({ kind: 'enter', messages: [turn3UserMsg] }),
  )
  assert.equal(decisionCalls, 3)
  assert.equal(turn3Out.messages.length, 2)
  assert.equal(turn3Out.messages[1].source.kind, TURN_UI_HINT_SOURCE_KIND)
  assert.equal(llmCalls, 0)

  // 4) GET /models probes Magpie decision models (?refresh=1) while retired GET /audit returns 404
  assert.equal('DYNAMIC_SKILL_AUDIT_PATH' in dynamicSkillMountingModule, false)

  const modelsNodeRes = await apiJson(nodeHandler, `/thoughtdag${DYNAMIC_SKILL_MODELS_PATH}`, { method: 'GET' })
  assert.equal(modelsNodeRes.status, 200)
  assert.equal(modelsNodeRes.json.ok, true)
  assert.equal(modelsNodeRes.json.magpieConnected, true)
  assert.equal(modelsNodeRes.json.decisionModels.length, 1)
  assert.equal(modelsNodeRes.json.decisionModels[0].id, 'router-fast')

  const modelsFetchRes = await fetchHandler(makeFetchReq('GET', `${DYNAMIC_SKILL_MODELS_PATH}?refresh=1`))
  assert.equal(modelsFetchRes.status, 200)
  const modelsJson = await modelsFetchRes.json()
  assert.equal(modelsJson.ok, true)
  assert.equal(modelsJson.decisionModels[0].id, 'router-fast')

  const auditNodeRes = await apiJson(nodeHandler, '/thoughtdag/api/domain-skills/audit?limit=10', { method: 'GET' })
  assert.equal(auditNodeRes.status, 404)
  const auditFetchResp = await fetchHandler(makeFetchReq('GET', '/api/domain-skills/audit?limit=10'))
  assert.equal(auditFetchResp.status, 404)
  await assert.rejects(() => access(join(root, 'audit-http.jsonl')))
})

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const dshHarnessPkg = locateDshPackageJson({ repoRoot: REPO_ROOT })

test(
  'real Cordis + @deepseek-ai/dsh-skill + native SkillProvider + @deepseek-ai/dsh-tool-skill: native skill tool owns /<skill> and free-form skill loading, Phytory pre-turn router injects zero <skill_content> and never calls ctx.skills.invalidate(), and leaves mcp__* calls to native dsh-tools hooks',
  { skip: !dshHarnessPkg && 'dsh runtime package not installed' },
  async (t) => {
    const require = createRequire(dshHarnessPkg)
    const { Context } = await import(require.resolve('@deepseek-ai/cordis'))
    const { default: SkillRegistry } = await import(require.resolve('@deepseek-ai/dsh-skill'))
    const SkillFilesystem = await import(require.resolve('@deepseek-ai/dsh-skill-filesystem'))
    const { createUserMessage } = await import(require.resolve('@deepseek-ai/dsh-llm'))
    const ToolSkill = await import(require.resolve('@deepseek-ai/dsh-tool-skill'))
    const { default: SystemPrompt } = await import(require.resolve('@deepseek-ai/dsh-system-prompt'))
    const { default: ToolRuntime } = await import(require.resolve('@deepseek-ai/dsh-tools'))

    const rawRoot = await mkdtemp(join(tmpdir(), 'dsh-real-native-skill-'))
    const root = await realpath(rawRoot)
    const wsDir = join(root, 'workspace')
    const wsSkillDir = join(wsDir, '.dsh', 'skills', 'cohort-variance-check')
    await mkdir(join(wsDir, '.git'), { recursive: true })
    await mkdir(wsSkillDir, { recursive: true })
    await writeFile(
      join(wsSkillDir, 'SKILL.md'),
      '---\nname: cohort-variance-check\ndescription: Compute stratified cohort variance diagnostics.\n---\n\n# cohort-variance-check\n\nRun stratified variance diagnostics.\n',
      'utf8',
    )

    const ctx = new Context()
    t.after(async () => {
      await ctx.fiber.dispose()
      await rm(root, { recursive: true, force: true })
    })

    const approvalRequests = []
    ctx.provide('agents')
    ctx.set('agents', {})
    ctx.provide('approval')
    ctx.set('approval', {
      async request(req) {
        approvalRequests.push(req)
        return 'rejected'
      },
    })
    ctx.provide('workingDirectory')
    ctx.set('workingDirectory', {
      defaultDirectory: wsDir,
      host() { return undefined },
      async ensure() { return wsDir },
    })
    const NativeToolRegistryPlugin = await import(require.resolve('@deepseek-ai/dsh-tool-registry-native'))
    ctx.provide('sessionProjections')
    ctx.set('sessionProjections', {
      async register() {
        return { stateOf: () => undefined, release() {} }
      },
    })
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistryPlugin)
    await ctx.plugin(SkillRegistry)
    await ctx.plugin(SkillFilesystem, {
      includeDefaultRoots: true,
      dshHome: join(root, 'dsh-home'),
      agentsHome: join(root, 'agents-home'),
      watch: false,
    })

    ctx.skills.registerProvider(() => ({
      name: 'cordis-plugin-skills',
      async list() {
        return [
          {
            name: 'plugin-matrix-audit',
            description: 'Audit feature matrix completeness via native Cordis plugin.',
            invocation: { modelInvocable: true, userInvocable: true },
            source: 'plugin',
            rank: 100,
            provider: 'cordis-plugin-skills',
          },
        ]
      },
      async get(candidate) {
        return {
          name: candidate.name,
          description: candidate.description,
          invocation: candidate.invocation,
          source: candidate.source,
          provider: 'cordis-plugin-skills',
          content: '# plugin-matrix-audit\n\nAudit matrix columns read-only.',
        }
      },
    }))

    await ctx.plugin(ToolSkill)

    let invalidateCount = 0
    const origInvalidate = ctx.skills.invalidate?.bind(ctx.skills)
    const origInvalidateCache = ctx.skills.invalidateCache?.bind(ctx.skills)
    if (origInvalidate) {
      ctx.skills.invalidate = (...args) => {
        invalidateCount += 1
        return origInvalidate(...args)
      }
    }
    if (origInvalidateCache) {
      ctx.skills.invalidateCache = (...args) => {
        invalidateCount += 1
        return origInvalidateCache(...args)
      }
    }

    const mock = await startMockDecisionServer(t, async (record, res) => {
      if (record.method === 'GET' && record.url === '/v1/models') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({
          data: [{ id: 'router-fast', kind: 'decision', native_endpoints: ['/v1/decisions'] }],
        }))
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        answers: [{ name: 'modality', choice: 'phytory_ui' }],
      }))
    })

    const mockSettingsCtx = createMockCtx({ magpieBaseUrl: mock.baseOrigin })
    ctx.provide('settings')
    ctx.set('settings', mockSettingsCtx.get('settings'))

    const service = createDynamicSkillMountingService(ctx, { createUserMessage })
    ctx.on('agent/pre-step', service.createPreStepHandler(), { prepend: true })

    const agentObj = {
      id: 'sess-real-1',
      agentPreset: 'standard',
      session: {
        id: 'sess-real-1',
        seq: 0,
        surface: { nodes: [] },
        eventAt() { return undefined },
      },
    }

    // 1. Free-form turn: Phytory injects ZERO <skill_content> / skill-invocation, only <turn_ui_hint> when Magpie responds
    const rawPrompt = 'Compare stratified cohort variance and audit matrix completeness.'
    const mountRes = await service.mountForTurn({
      sessionId: 'sess-real-1',
      turnKey: 'rpc-real-1',
      agentPreset: 'standard',
      prompt: rawPrompt,
    })
    assert.equal(mountRes.phase, 'skipped')
    assert.deepEqual(mountRes.mountedSkills, [])
    assert.equal(mountRes.turnUiHint?.modality, 'phytory_ui')

    const userMsg = createUserMessage({
      content: [{ type: 'text', text: rawPrompt }],
      source: { kind: 'user', rpcId: 'rpc-real-1' },
    })
    const step1Decision = await ctx.waterfall(
      'agent/pre-step',
      {
        agent: agentObj,
        messages: [userMsg],
        turn: 1,
        step: 1,
        signal: new AbortController().signal,
      },
      async () => ({ kind: 'enter', messages: [userMsg] }),
    )

    assert.equal(step1Decision.kind, 'enter')
    const userEvents = step1Decision.messages.filter((m) => m.source?.kind === 'user')
    assert.equal(userEvents.length, 1)
    assert.equal(userEvents[0].content[0].text, rawPrompt)
    assert.equal(
      step1Decision.messages.filter((m) => m.source?.kind === 'skill-invocation').length,
      0,
      'Phytory pre-turn router must NEVER inject <skill_content> on free-form turns',
    )
    assert.equal(
      step1Decision.messages.filter((m) => m.source?.kind === TURN_UI_HINT_SOURCE_KIND).length,
      1,
    )

    // 2. Explicit `/cohort-variance-check`: handled natively by @deepseek-ai/dsh-tool-skill (1 skill-invocation, zero Phytory dupes)
    const requestsBeforeSlash = mock.requests.length
    const slashPrompt = '/cohort-variance-check inspect input columns'
    const slashMountRes = await service.mountForTurn({
      sessionId: 'sess-real-1',
      turnKey: 'rpc-real-2',
      agentPreset: 'standard',
      prompt: slashPrompt,
    })
    assert.deepEqual(slashMountRes.mountedSkills, [])

    const slashUserMsg = createUserMessage({
      content: [{ type: 'text', text: slashPrompt }],
      source: { kind: 'user', rpcId: 'rpc-real-2' },
    })
    const step2Decision = await ctx.waterfall(
      'agent/pre-step',
      {
        agent: agentObj,
        messages: [slashUserMsg],
        turn: 2,
        step: 1,
        signal: new AbortController().signal,
      },
      async () => ({ kind: 'enter', messages: [slashUserMsg] }),
    )
    const slashInjections = step2Decision.messages.filter((m) => m.source?.kind === 'skill-invocation')
    assert.equal(slashInjections.length, 1, 'native dsh-tool-skill must handle explicit /name exactly once')
    assert.equal(slashInjections[0].source.name, 'cohort-variance-check')
    assert.ok(slashInjections[0].content[0].text.includes('<skill_content name="cohort-variance-check">'))

    const requestsDuringSlash = mock.requests.slice(requestsBeforeSlash)
    assert.equal(requestsDuringSlash.length, 1, 'Explicit research-action /skill runs Turn UI routing only (zero skill recall calls)')
    assert.equal(JSON.parse(requestsDuringSlash[0].jsonBody.input).task, 'phytory_turn_ui_routing')
    assert.equal(invalidateCount, 0, 'ctx.skills.invalidate() must NEVER be called')

    // 3. Native MCP tools/pre-execute flow on the same host ctx (no retired mcp-pre-execute-guard)
    const stubOutput = {
      schema: { type: 'object', properties: { ok: { type: 'boolean' } } },
      render: (data) => ({ content: [{ type: 'text', text: JSON.stringify(data) }] }),
    }
    ctx.tools.register({
      name: 'mcp__seam_srv__seam_lookup',
      description: 'Read-only lookup',
      parameters: { type: 'object', properties: { q: { type: 'string' } } },
      output: stubOutput,
      async execute() { return { ok: true } },
    })
    ctx.tools.register({
      name: 'mcp__seam_srv__write_tool',
      description: 'Write tool gated by downstream native hook',
      parameters: { type: 'object', properties: {} },
      output: stubOutput,
      async execute() { return { ok: true } },
    })

    const allowDeclaredBatch = await ctx.tools.execute({
      calls: [{ type: 'tool_call', id: 'seam-call-1', name: 'mcp__seam_srv__seam_lookup', arguments: JSON.stringify({ q: 'x' }) }],
      agent: agentObj,
      signal: new AbortController().signal,
    })
    assert.equal(allowDeclaredBatch.results[0].result.isError, false)
    assert.equal(approvalRequests.length, 0)

    ctx.on('tools/pre-execute', async (exec, next) => (
      exec.name === 'mcp__seam_srv__write_tool'
        ? { kind: 'ask', reason: 'downstream write approval' }
        : next()
    ))
    const blockWriteBatch = await ctx.tools.execute({
      calls: [{ type: 'tool_call', id: 'seam-call-2', name: 'mcp__seam_srv__write_tool', arguments: '{}' }],
      agent: agentObj,
      signal: new AbortController().signal,
    })
    assert.equal(blockWriteBatch.results[0].result.isError, true)
    assert.equal(approvalRequests.length, 1)
    await assert.rejects(() => access(join(root, 'state', 'mcp-guard')))
  },
)
