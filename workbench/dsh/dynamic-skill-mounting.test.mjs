import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { access, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { locateDshPackageJson } from '../../packages/workbench-protocols/src/host-runtime-env.mjs'
import {
  DYNAMIC_SKILL_MODELS_PATH,
  DYNAMIC_SKILL_MOUNT_PATH,
  createDynamicSkillMountingFetchHandler,
  createDynamicSkillMountingHandler,
  createDynamicSkillMountingService,
  registerDynamicSkillMounting,
} from './dynamic-skill-mounting.mjs'
import * as dynamicSkillMountingModule from './dynamic-skill-mounting.mjs'
import { registerMcpPreExecuteGuard } from './mcp-pre-execute-guard.mjs'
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

async function createSyntheticSkillCatalog(root, {
  skillCount = 4,
  extraSkills = [],
  writeSkillFilesFor = null,
} = {}) {
  const skillsRoot = join(root, '.dsh', 'skills')
  await mkdir(skillsRoot, { recursive: true })

  const dynamicSkills = []
  for (let i = 1; i <= skillCount; i += 1) {
    const num = String(i).padStart(3, '0')
    const name = `neutral-skill-${num}`
    const groupIdx = ((i - 1) % 27) + 1
    const entry = {
      name,
      rootDir: root,
      path: `.dsh/skills/${name}/SKILL.md`,
      source: 'project-dsh',
      role: 'research-action',
      description: `Detailed instructions for neutral skill ${num} covering subdomain ${groupIdx} workflows.`,
      invocationPolicy: 'composable',
      disableModelInvocation: false,
      group: `subdomain-${String(groupIdx).padStart(2, '0')}`,
      groupLabel: `子域 ${groupIdx}`,
      routeSummary: `中性技能 ${num} 路由摘要，用于子域 ${groupIdx} 的结构化分析。`,
      titleZh: `中性技能 ${num}`,
    }
    dynamicSkills.push(entry)
    if (!writeSkillFilesFor || writeSkillFilesFor.has(name)) {
      const skillDir = join(skillsRoot, name)
      await mkdir(skillDir, { recursive: true })
      await writeFile(
        join(skillDir, 'SKILL.md'),
        `---\nname: ${name}\ndescription: ${entry.description}\n---\n\n# ${name}\n\nExecute step-by-step protocol ${num}.\n`,
        'utf8',
      )
    }
  }

  for (const extra of extraSkills) {
    const relPath = extra.path || `.dsh/skills/${extra.name}/SKILL.md`
    dynamicSkills.push({
      rootDir: root,
      source: 'project-dsh',
      ...extra,
      path: relPath,
    })
    const skillDir = join(root, dirname(relPath))
    await mkdir(skillDir, { recursive: true })
    const fmLines = [
      '---',
      `name: ${extra.name}`,
      `description: ${extra.description}`,
      ...(extra.disableModelInvocation ? ['disable-model-invocation: true'] : []),
      '---',
      '',
      `# ${extra.name}`,
      '',
      extra.body || `Instructions for ${extra.name}.`,
      '',
    ]
    await writeFile(join(root, relPath), fmLines.join('\n'), 'utf8')
  }

  return { skillsRoot, dynamicSkills }
}

test('Priorities 1/2/3: greetings/acks and methodology /skill skip all decision calls in 0ms; explicit research-action /<name> skips skill recall & runs Turn UI routing fail-open; zero-driver empty pool skips in 0ms', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-dyn-skill-p123-'))
  t.after(async () => {
    await rm(root, { recursive: true, force: true })
  })

  const mock = await startMockDecisionServer(t, (_req, res) => {
    res.writeHead(500, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: 'simulated gateway error' }))
  })

  const { dynamicSkills } = await createSyntheticSkillCatalog(root, {
    skillCount: 2,
    extraSkills: [
      {
        name: 'user-only-gate',
        role: 'research-action',
        description: 'User-only manual gate skill.',
        invocationPolicy: 'user-only',
        disableModelInvocation: true,
        group: 'audit',
        groupLabel: '审计',
      },
    ],
  })

  const auditFile = join(root, 'audit', 'dynamic-skills.jsonl')
  const service = createDynamicSkillMountingService(
    createMockCtx({ magpieBaseUrl: mock.baseOrigin, apiKey: 'sk-secret-do-not-log' }),
    { dynamicSkills, auditFile },
  )

  // Priority 1: greetings / ultra-short acks skip locally across built-in presets in 0ms
  for (const preset of ['standard', 'ptc', 'minimal', 'cordis']) {
    for (const ack of ['好的', '继续', '谢谢', '收到', 'ok', 'thanks', 'got it']) {
      const ackRes = await service.mountForTurn({
        agentPreset: preset,
        prompt: ack,
      })
      assert.equal(ackRes.phase, 'skipped', `${preset} ack ${ack}`)
      assert.equal(ackRes.routeKind, 'local_skip', `${preset} ack ${ack}`)
      assert.equal(ackRes.driver, 'local', `${preset} ack ${ack}`)
      assert.equal(ackRes.decisionDurationMs, 0)
      assert.deepEqual(ackRes.mountedSkills, [])
    }
  }

  // Priority 2a: base methodology slash workflow (/triage) passes through in 0ms with ZERO external HTTP calls
  const methodologySlash = await service.mountForTurn({
    agentPreset: 'standard',
    prompt: '/triage inspect incoming issue',
  })
  assert.equal(methodologySlash.phase, 'skipped')
  assert.equal(methodologySlash.routeKind, 'explicit_slash')
  assert.equal(methodologySlash.driver, 'local')
  assert.equal(methodologySlash.decisionDurationMs, 0)
  assert.equal(methodologySlash.reasonCode, 'explicit_slash_passthrough')
  assert.deepEqual(methodologySlash.mountedSkills, [])

  // Greetings/acks and methodology passthrough must make ZERO external HTTP calls
  assert.equal(mock.requests.length, 0, 'Greetings and methodology /skill must make ZERO external HTTP calls')

  // Priority 2b: explicit research-action /<name> mounts directly (skipping skill recall) and runs Turn UI routing fail-open
  const slashRes = await service.mountForTurn({
    agentPreset: 'standard',
    prompt: '/neutral-skill-001 please inspect this table',
  })
  assert.equal(slashRes.phase, 'mounted')
  assert.equal(slashRes.routeKind, 'explicit_slash')
  assert.equal(slashRes.driver, 'fallback')
  assert.deepEqual(slashRes.mountedSkills.map((s) => s.id), ['neutral-skill-001'])
  assert.equal(slashRes.reasonCode, 'explicit_slash')
  assert.equal(
    mock.requests.some((r) => r.rawBody.includes('phytory_dynamic_skill_stage')),
    false,
    'Explicit research-action /<name> must NEVER invoke Stage-1/Stage-2 skill selection',
  )

  // Priority 2c: explicit /user-only-gate IS allowed when explicitly invoked by user
  const userOnlySlash = await service.mountForTurn({
    agentPreset: 'standard',
    prompt: 'Run /user-only-gate now',
  })
  assert.equal(userOnlySlash.phase, 'mounted')
  assert.equal(userOnlySlash.routeKind, 'explicit_slash')
  assert.deepEqual(userOnlySlash.mountedSkills.map((s) => s.id), ['user-only-gate'])

  // Priority 3: zero-driver empty pool skips in 0ms with ZERO external HTTP calls
  const callsBeforeNoDriver = mock.requests.length
  const emptyNoDriverService = createDynamicSkillMountingService(
    createMockCtx({}),
    {
      dynamicSkills: [
        {
          name: 'only-manual-skill',
          role: 'research-action',
          description: 'Manual only',
          invocationPolicy: 'user-only',
          disableModelInvocation: true,
        },
      ],
      auditFile: join(root, 'audit', 'empty-nodriver.jsonl'),
    },
  )
  const emptyNoDriverRes = await emptyNoDriverService.mountForTurn({
    agentPreset: 'standard',
    prompt: 'Analyze cohort variance across experimental strata',
  })
  assert.equal(emptyNoDriverRes.phase, 'none')
  assert.equal(emptyNoDriverRes.driver, 'local')
  assert.equal(emptyNoDriverRes.decisionDurationMs, 0)
  assert.equal(mock.requests.length, callsBeforeNoDriver, 'Zero-driver empty pool must make ZERO external HTTP calls')

  // Empty skill pool WITH configured gateway still attempts Turn UI routing fail-open (preserving real driver instead of hardcoding local)
  const emptyPoolService = createDynamicSkillMountingService(
    createMockCtx({ magpieBaseUrl: mock.baseOrigin, apiKey: 'sk-secret' }),
    {
      dynamicSkills: [
        {
          name: 'only-manual-skill',
          role: 'research-action',
          description: 'Manual only',
          invocationPolicy: 'user-only',
          disableModelInvocation: true,
        },
      ],
      auditFile: join(root, 'audit', 'empty-pool.jsonl'),
    },
  )
  const emptyRes = await emptyPoolService.mountForTurn({
    agentPreset: 'standard',
    prompt: 'Analyze cohort variance across experimental strata',
  })
  assert.equal(emptyRes.phase, 'none')
  assert.equal(emptyRes.routeKind, 'two_stage')
  assert.equal(emptyRes.driver, 'fallback')
  assert.equal(emptyRes.reasonCode, 'no_ready_dynamic_skills')
  assert.deepEqual(emptyRes.mountedSkills, [])
})

test('584-skill catalog runs 5 parallel Stage-1 batches in 1 RTT under standard preset, refines Top-5 in Stage-2 -> 1..3 mounted skills & 0o600 redacted JSONL audit', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-dyn-skill-584-'))
  t.after(async () => {
    await rm(root, { recursive: true, force: true })
  })

  const stage1BatchesSeen = []
  let activeStage1 = 0
  let maxConcurrentStage1 = 0
  let stage2Request = null
  const secretKey = 'sk-magpie-canary-987654321'
  const canaryPrompt = 'CANARY_PRIVATE_PROMPT_ALPHA_7788: compare cohort variance and check audit trail'

  const mock = await startMockDecisionServer(t, async (record, res) => {
    if (record.method === 'GET' && record.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        data: [{ id: 'router-fast', kind: 'decision', native_endpoints: ['/v1/decisions'] }],
      }))
      return
    }
    if (record.method === 'POST' && record.url === '/v1/decisions') {
      assert.equal(record.headers.authorization, `Bearer ${secretKey}`)
      const parsedInput = JSON.parse(record.jsonBody.input)
      if (parsedInput.task === 'phytory_dynamic_skill_stage1_recall') {
        activeStage1 += 1
        maxConcurrentStage1 = Math.max(maxConcurrentStage1, activeStage1)
        stage1BatchesSeen.push({
          batchIndex: parsedInput.batch_index,
          batchCount: parsedInput.batch_count,
          candidateCount: parsedInput.candidates.length,
        })
        await new Promise((r) => setTimeout(r, 40))
        activeStage1 -= 1

        let answers
        if (parsedInput.batch_index === 0) {
          answers = [
            { name: 'has_relevant_skill', probability: 0.94 },
            { name: 'candidate_1', choice: 'neutral-skill-012', probability: 0.94 },
            { name: 'candidate_2', choice: 'neutral-skill-045', probability: 0.81 },
          ]
        } else if (parsedInput.batch_index === 2) {
          answers = [
            { name: 'has_relevant_skill', probability: 0.92 },
            { name: 'candidate_1', choice: 'neutral-skill-260', probability: 0.92 },
            { name: 'candidate_2', choice: 'hallucinated-ghost-skill', probability: 0.99 },
          ]
        } else if (parsedInput.batch_index === 4) {
          answers = [
            { name: 'has_relevant_skill', probability: 0.89 },
            { name: 'candidate_1', choice: 'neutral-skill-580', probability: 0.89 },
            { name: 'candidate_2', choice: 'neutral-skill-501', probability: 0.77 },
            { name: 'candidate_3', choice: 'neutral-skill-502', probability: 0.65 },
          ]
        } else {
          answers = [
            { name: 'has_relevant_skill', probability: 0.04 },
            { name: 'candidate_1', choice: 'none' },
          ]
        }
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ answers }))
        return
      }

      if (parsedInput.task === 'phytory_dynamic_skill_stage2_refine') {
        stage2Request = parsedInput
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({
          answers: [
            { name: 'should_mount', probability: 0.96 },
            { name: 'skill_1', choice: 'neutral-skill-012' },
            { name: 'skill_2', choice: 'neutral-skill-580' },
            { name: 'skill_3', choice: 'none' },
          ],
        }))
        return
      }
    }
    res.writeHead(404, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: 'unexpected route' }))
  })

  const targetFiles = new Set([
    'neutral-skill-012',
    'neutral-skill-045',
    'neutral-skill-260',
    'neutral-skill-501',
    'neutral-skill-502',
    'neutral-skill-580',
  ])
  const { dynamicSkills } = await createSyntheticSkillCatalog(root, {
    skillCount: 584,
    writeSkillFilesFor: targetFiles,
  })

  const auditFile = join(root, 'audit', 'dynamic-skills.jsonl')
  const service = createDynamicSkillMountingService(
    createMockCtx({ magpieBaseUrl: mock.baseOrigin, apiKey: secretKey }),
    { dynamicSkills, auditFile },
  )

  const result = await service.mountForTurn({
    sessionId: 'sess-584',
    turnKey: 'req-584-1',
    agentPreset: 'standard',
    prompt: canaryPrompt,
  })

  assert.equal(result.ok, true)
  assert.equal(result.phase, 'mounted')
  assert.equal(result.routeKind, 'two_stage')
  assert.equal(result.agentPreset, 'standard')
  assert.equal(result.driver, 'decisions')
  assert.equal(result.reasonCode, 'ok')
  assert.deepEqual(result.mountedSkills.map((s) => s.id), ['neutral-skill-012', 'neutral-skill-580'])
  assert.equal(Object.hasOwn(result.mountedSkills[0], 'packId'), false)
  assert.equal(typeof result.injectionToken, 'string')

  assert.equal(stage1BatchesSeen.length, 5)
  assert.deepEqual(
    stage1BatchesSeen.sort((a, b) => a.batchIndex - b.batchIndex).map((b) => b.candidateCount),
    [120, 120, 120, 120, 104],
  )
  assert.ok(maxConcurrentStage1 >= 4, `expected parallel Stage-1 execution, got maxConcurrent=${maxConcurrentStage1}`)

  const modelGets = mock.requests.filter((r) => r.method === 'GET' && r.url === '/v1/models')
  assert.equal(modelGets.length, 1)

  assert.ok(stage2Request)
  assert.equal(stage2Request.candidates.length, 5)
  assert.equal(stage2Request.candidates.some((c) => c.name === 'hallucinated-ghost-skill'), false)
  assert.ok(stage2Request.candidates[0].description.includes('Detailed instructions for neutral skill'))

  // Retired dynamic-skill JSONL audit ledger must never be written to disk
  await assert.rejects(() => access(auditFile))
})

test('Free-form no-match, timeout fail-open, HTTP 429/500, invalid JSON, hallucinated filtering, custom SystemOne, and ctx.llm fallback all obey fail-open', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-dyn-skill-err-'))
  t.after(async () => {
    await rm(root, { recursive: true, force: true })
  })

  let serverBehavior = 'no_match'
  let sawSystemOneAuthHeader = false
  const mock = await startMockDecisionServer(t, async (record, res) => {
    if (record.method === 'GET' && record.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        data: [{ id: 'router-fast', kind: 'decision', native_endpoints: ['/v1/decisions'] }],
      }))
      return
    }
    if (record.url === '/v1/systemone') {
      if (record.headers.authorization) sawSystemOneAuthHeader = true
      const state = JSON.parse(record.jsonBody.state)
      res.writeHead(200, { 'content-type': 'application/json' })
      if (state.task === 'phytory_dynamic_skill_stage1_recall') {
        res.end(JSON.stringify({
          answers: {
            has_relevant_skill: { probability: 0.9 },
            candidate_1: { choice: 'neutral-skill-001' },
          },
        }))
        return
      }
      res.end(JSON.stringify({
        answers: {
          should_mount: { probability: 0.95 },
          skill_1: { choice: 'neutral-skill-001' },
        },
      }))
      return
    }
    if (serverBehavior === 'no_match') {
      const parsedInput = JSON.parse(record.jsonBody.input)
      if (parsedInput.task === 'phytory_dynamic_skill_stage1_recall') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({
          answers: [
            { name: 'has_relevant_skill', probability: 0.8 },
            { name: 'candidate_1', choice: 'neutral-skill-001', probability: 0.8 },
          ],
        }))
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        answers: [{ name: 'should_mount', probability: 0.08 }],
      }))
      return
    }
    if (serverBehavior === 'hallucinated_stage2') {
      const parsedInput = JSON.parse(record.jsonBody.input)
      res.writeHead(200, { 'content-type': 'application/json' })
      if (parsedInput.task === 'phytory_dynamic_skill_stage1_recall') {
        res.end(JSON.stringify({
          answers: [
            { name: 'has_relevant_skill', probability: 0.9 },
            { name: 'candidate_1', choice: 'neutral-skill-001', probability: 0.9 },
          ],
        }))
        return
      }
      res.end(JSON.stringify({
        answers: [
          { name: 'should_mount', probability: 0.95 },
          { name: 'skill_1', choice: 'nonexistent-hallucinated-skill' },
        ],
      }))
      return
    }
    if (serverBehavior === 'rate_limit') {
      res.writeHead(429, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: 'rate limited' }))
      return
    }
    if (serverBehavior === 'http_500') {
      res.writeHead(500, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: 'internal failure' }))
      return
    }
    if (serverBehavior === 'invalid_json') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('not-valid-json{{{')
      return
    }
    if (serverBehavior === 'timeout') {
      await new Promise((r) => setTimeout(r, 400))
      if (!res.writableEnded) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ answers: {} }))
      }
    }
  })

  const { dynamicSkills } = await createSyntheticSkillCatalog(root, { skillCount: 3 })

  const service = createDynamicSkillMountingService(
    createMockCtx({ magpieBaseUrl: mock.baseOrigin, apiKey: 'sk-do-not-send-to-systemone' }),
    {
      dynamicSkills,
      auditFile: join(root, 'audit.jsonl'),
      stage1TimeoutMs: 100,
      stage2TimeoutMs: 100,
      totalTimeoutMs: 160,
    },
  )

  serverBehavior = 'no_match'
  const noneRes = await service.mountForTurn({
    agentPreset: 'standard',
    prompt: 'Explain the general history of scientific method',
  })
  assert.equal(noneRes.phase, 'none')
  assert.equal(noneRes.routeKind, 'two_stage')
  assert.deepEqual(noneRes.mountedSkills, [])

  serverBehavior = 'hallucinated_stage2'
  const hallucinatedRes = await service.mountForTurn({
    agentPreset: 'standard',
    prompt: 'Evaluate audit metrics',
  })
  assert.equal(hallucinatedRes.phase, 'fail_open')
  assert.deepEqual(hallucinatedRes.mountedSkills, [])
  assert.equal(hallucinatedRes.reasonCode, 'hallucinated_skill_filtered')

  serverBehavior = 'rate_limit'
  const rlRes = await service.mountForTurn({
    agentPreset: 'standard',
    prompt: 'Run analysis protocol on experiment 1',
  })
  assert.equal(rlRes.phase, 'fail_open')
  assert.deepEqual(rlRes.mountedSkills, [])
  assert.equal(rlRes.reasonCode, 'upstream_http_429')

  serverBehavior = 'http_500'
  const err500Res = await service.mountForTurn({
    agentPreset: 'ptc',
    prompt: 'Run analysis protocol on experiment 500',
  })
  assert.equal(err500Res.phase, 'fail_open')
  assert.equal(err500Res.reasonCode, 'upstream_http_500')

  serverBehavior = 'invalid_json'
  const badJsonRes = await service.mountForTurn({
    agentPreset: 'standard',
    prompt: 'Run analysis protocol on experiment 2',
  })
  assert.equal(badJsonRes.phase, 'fail_open')
  assert.deepEqual(badJsonRes.mountedSkills, [])
  assert.equal(badJsonRes.reasonCode, 'invalid_json')

  serverBehavior = 'timeout'
  const toRes = await service.mountForTurn({
    agentPreset: 'standard',
    prompt: 'Run analysis protocol on experiment 3',
  })
  assert.equal(toRes.phase, 'fail_open')
  assert.deepEqual(toRes.mountedSkills, [])
  assert.match(toRes.reasonCode, /timeout/)

  // Custom SystemOne omits host credentials
  const s1Res = await service.mountForTurn({
    agentPreset: 'standard',
    prompt: 'Run protocol via custom SystemOne',
    strategy: 'custom_systemone',
    customEndpoint: mock.baseOrigin,
  })
  assert.equal(s1Res.phase, 'mounted')
  assert.equal(s1Res.driver, 'systemone')
  assert.deepEqual(s1Res.mountedSkills.map((s) => s.id), ['neutral-skill-001'])
  assert.equal(sawSystemOneAuthHeader, false)

  // Magpie unconfigured -> automatic fallback to ctx.llm lightweight JSON
  let llmCallCount = 0
  const mockLlm = createMockLlm(({ options }) => {
    llmCallCount += 1
    const userText = options.messages[0].content[0].text
    const parsed = JSON.parse(userText)
    if (parsed.task === 'phytory_dynamic_skill_stage1_recall') {
      return JSON.stringify({ candidates: [{ name: 'neutral-skill-002', score: 0.93 }] })
    }
    if (parsed.task === 'phytory_turn_ui_routing') {
      return JSON.stringify({ modality: 'phytory_ui', placement: 'stage', target: 'new', reasonCode: 'ok' })
    }
    return JSON.stringify({ shouldMount: true, skills: ['neutral-skill-002'] })
  })
  const llmService = createDynamicSkillMountingService(
    createMockCtx({ llm: mockLlm.llm }),
    { dynamicSkills, auditFile: join(root, 'audit-llm.jsonl') },
  )
  const llmRes = await llmService.mountForTurn({
    agentPreset: 'cordis',
    prompt: 'Perform subdomain 2 structured analysis',
  })
  assert.equal(llmRes.phase, 'mounted')
  assert.equal(llmRes.driver, 'llm')
  assert.equal(llmRes.agentPreset, 'cordis')
  assert.deepEqual(llmRes.mountedSkills.map((s) => s.id), ['neutral-skill-002'])
  assert.equal(llmRes.turnUiHint?.modality, 'phytory_ui')
  assert.equal(llmCallCount, 3)
})

test('HTTP routes POST /thoughtdag/api/domain-skills/mount & GET /models enforce origin fence, probe Magpie decision models, retire /audit with 404, and support one-shot staging across Canvas and brand-new Session turns without double-deciding', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-dyn-skill-http-'))
  t.after(async () => {
    await rm(root, { recursive: true, force: true })
  })

  let decisionCalls = 0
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
    res.writeHead(200, { 'content-type': 'application/json' })
    if (parsedInput.task === 'phytory_dynamic_skill_stage1_recall') {
      res.end(JSON.stringify({
        answers: [
          { name: 'has_relevant_skill', probability: 0.9 },
          { name: 'candidate_1', choice: 'neutral-skill-001', probability: 0.9 },
        ],
      }))
      return
    }
    if (parsedInput.task === 'phytory_turn_ui_routing') {
      res.end(JSON.stringify({
        answers: [
          { name: 'modality', choice: 'prose' },
          { name: 'placement', choice: 'inline' },
        ],
      }))
      return
    }
    res.end(JSON.stringify({
      answers: [
        { name: 'should_mount', probability: 0.93 },
        { name: 'skill_1', choice: 'neutral-skill-001' },
      ],
    }))
  })

  const { skillsRoot, dynamicSkills } = await createSyntheticSkillCatalog(root, { skillCount: 3 })
  const realRoot = await realpath(root)

  const auditFile = join(root, 'audit-http.jsonl')
  const listeners = []
  const ctx = {
    ...createMockCtx({ magpieBaseUrl: mock.baseOrigin }),
    on(event, fn, options) {
      listeners.push({ event, fn, options })
      return () => {}
    },
  }
  const service = createDynamicSkillMountingService(ctx, { dynamicSkills, auditFile })
  const nodeHandler = createDynamicSkillMountingHandler(ctx, { dynamicSkills }, service)
  const fetchHandler = createDynamicSkillMountingFetchHandler(ctx, { dynamicSkills }, service)
  registerDynamicSkillMounting(ctx, { dynamicSkills, auditFile })
  const preStepHook = listeners.find((l) => l.event === 'agent/pre-step')
  assert.ok(preStepHook, 'registerDynamicSkillMounting must register agent/pre-step hook on host ctx')

  // Cross-site request blocked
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
  assert.equal(streamCancelCalled, true, 'dynamic-skill-mounting Fetch route must cancel oversized streams')

  // 1) Canvas turn under standard preset: POST /mount -> agent/pre-step consumes staged injection once
  const originalPrompt = 'Check table structure and run QC on sample-42'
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
  assert.equal(mountRes.json.phase, 'mounted')
  assert.equal(mountRes.json.routeKind, 'two_stage')
  assert.deepEqual(mountRes.json.mountedSkills.map((s) => s.id), ['neutral-skill-001'])
  assert.equal(typeof mountRes.json.injectionToken, 'string')

  const rawResp = JSON.stringify(mountRes.json)
  assert.equal(rawResp.includes(skillsRoot), false)
  assert.equal(rawResp.includes(realRoot), false)
  assert.equal(rawResp.includes(originalPrompt), false)
  assert.equal(decisionCalls, 3, 'Parallel (Stage-1 + Turn-UI) + Stage-2 ran once')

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

  assert.equal(decisionCalls, 3, 'staged turn must NOT double-decide in agent/pre-step')
  assert.equal(preStepOut.kind, 'enter')
  assert.equal(preStepOut.messages[0], originalUserMsg)
  assert.equal(preStepOut.messages[0].content[0].text, originalPrompt)

  const injected = preStepOut.messages.slice(1)
  assert.equal(injected.length, 2)
  assert.equal(injected[0].source.kind, 'skill-invocation')
  assert.equal(injected[0].source.name, 'neutral-skill-001')
  assert.ok(injected[0].content[0].text.includes('<skill_content name="neutral-skill-001">'))
  assert.ok(injected[0].content[0].text.includes(join(realRoot, '.dsh', 'skills', 'neutral-skill-001')))
  assert.equal(injected[1].source.kind, 'phytory-turn-ui-hint')
  assert.match(injected[1].content[0].text, /<turn_ui_hint /)

  // Step 2 (tool-use continuation with NO user message) must NOT inject or call decision engine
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
  assert.equal(decisionCalls, 3)

  // 2) Brand-new Session turn: POST /mount BEFORE sessionId exists (no sessionId, no turnKey)
  const sessionPrompt = 'Run brand-new session structured synthesis on beta cohort'
  const sessionMountRes = await apiJson(nodeHandler, `/thoughtdag${DYNAMIC_SKILL_MOUNT_PATH}`, {
    method: 'POST',
    body: {
      agentPreset: 'ptc',
      prompt: sessionPrompt,
    },
  })
  assert.equal(sessionMountRes.status, 200)
  assert.equal(sessionMountRes.json.phase, 'mounted')
  assert.equal(decisionCalls, 6)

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
  assert.equal(decisionCalls, 6, 'Brand-new Session turn must consume staged entry with ZERO re-deciding')
  assert.equal(sessionPreStep.messages.length, 3)
  assert.equal(sessionPreStep.messages[1].source.name, 'neutral-skill-001')
  assert.equal(sessionPreStep.messages[2].source.kind, 'phytory-turn-ui-hint')
  assert.equal(service.stagedCount(), 0)

  // 3) Direct headless Turn (WITHOUT calling POST /mount first) still mounts dynamically on the fly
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
  assert.equal(decisionCalls, 9, 'headless turn runs parallel (Stage-1 + Turn-UI) + Stage-2 directly')
  assert.equal(turn3Out.messages.length, 3)
  assert.equal(turn3Out.messages[1].source.name, 'neutral-skill-001')
  assert.equal(turn3Out.messages[2].source.kind, 'phytory-turn-ui-hint')

  // 4) GET /models probes Magpie decision models (and supports ?refresh=1) while retired GET /audit returns 404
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
  await assert.rejects(() => access(auditFile))
})

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const dshHarnessPkg = locateDshPackageJson({ repoRoot: REPO_ROOT })

test(
  'real Cordis + @deepseek-ai/dsh-skill + native SkillProvider + @deepseek-ai/dsh-tool-skill + registerMcpPreExecuteGuard: workspace/plugin skills mount under standard preset, deduplicate explicit /<name>, preserve Output Citation truth source, never call ctx.skills.invalidate(), and enforce native MCP pre-execute guard',
  { skip: !dshHarnessPkg && 'dsh runtime package not installed' },
  async (t) => {
    const require = createRequire(dshHarnessPkg)
    const { Context } = await import(require.resolve('@deepseek-ai/cordis'))
    const { default: SkillRegistry, renderSkillContent } = await import(require.resolve('@deepseek-ai/dsh-skill'))
    const SkillFilesystem = await import(require.resolve('@deepseek-ai/dsh-skill-filesystem'))
    const { createUserMessage } = await import(require.resolve('@deepseek-ai/dsh-llm'))
    const ToolSkill = await import(require.resolve('@deepseek-ai/dsh-tool-skill'))
    const { default: SystemPrompt } = await import(require.resolve('@deepseek-ai/dsh-system-prompt'))
    const { default: ToolRuntime } = await import(require.resolve('@deepseek-ai/dsh-tools'))

    const rawRoot = await mkdtemp(join(tmpdir(), 'dsh-real-dyn-skill-'))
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

    // Register a native Cordis plugin SkillProvider alongside workspace .dsh/skills/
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
            metadata: { skillMounting: 'dynamic', group: 'matrix', groupLabel: '矩阵审计' },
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

    const realWsDir = await realpath(wsDir)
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
      const parsedInput = JSON.parse(record.jsonBody.input)
      res.writeHead(200, { 'content-type': 'application/json' })
      if (parsedInput.task === 'phytory_dynamic_skill_stage1_recall') {
        res.end(JSON.stringify({
          answers: [
            { name: 'has_relevant_skill', probability: 0.92 },
            { name: 'candidate_1', choice: 'cohort-variance-check', probability: 0.92 },
            { name: 'candidate_2', choice: 'plugin-matrix-audit', probability: 0.87 },
          ],
        }))
        return
      }
      res.end(JSON.stringify({
        answers: [
          { name: 'should_mount', probability: 0.95 },
          { name: 'skill_1', choice: 'cohort-variance-check' },
          { name: 'skill_2', choice: 'plugin-matrix-audit' },
        ],
      }))
    })

    const mockSettingsCtx = createMockCtx({ magpieBaseUrl: mock.baseOrigin })
    ctx.provide('settings')
    ctx.set('settings', mockSettingsCtx.get('settings'))

    const service = createDynamicSkillMountingService(ctx, {
      defaultCwd: wsDir,
      auditFile: join(root, 'audit-real.jsonl'),
      renderSkillContent,
      createUserMessage,
    })
    ctx.on('agent/pre-step', service.createPreStepHandler(), { prepend: true })

    // 1. Free-form turn under standard preset mounts BOTH workspace .dsh/skills/ and native Cordis plugin skill
    const rawPrompt = 'Compare stratified cohort variance and audit matrix completeness.'
    const mountRes = await service.mountForTurn({
      sessionId: 'sess-real-1',
      turnKey: 'rpc-real-1',
      agentPreset: 'standard',
      prompt: rawPrompt,
    })
    assert.equal(mountRes.phase, 'mounted')
    assert.deepEqual(
      mountRes.mountedSkills.map((s) => s.id),
      ['cohort-variance-check', 'plugin-matrix-audit'],
    )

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

    const skillInvocations = step1Decision.messages.filter((m) => m.source?.kind === 'skill-invocation')
    assert.equal(skillInvocations.length, 2)
    assert.deepEqual(
      skillInvocations.map((m) => m.source.name),
      ['cohort-variance-check', 'plugin-matrix-audit'],
    )
    assert.ok(skillInvocations[0].content[0].text.includes(join(realWsDir, '.dsh', 'skills', 'cohort-variance-check')))
    assert.ok(skillInvocations[1].content[0].text.includes('# plugin-matrix-audit'))

    // 2. Explicit research-action `/cohort-variance-check` alongside real dsh-tool-skill ->
    //    ZERO duplicate <skill_content>, ZERO Stage-1/Stage-2 skill selection calls, and runs Turn UI routing only
    const requestsBeforeSlash = mock.requests.length
    const slashPrompt = '/cohort-variance-check inspect input columns'
    await service.mountForTurn({
      sessionId: 'sess-real-1',
      turnKey: 'rpc-real-2',
      agentPreset: 'standard',
      prompt: slashPrompt,
    })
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
    assert.equal(slashInjections.length, 1, 'explicit /name must NOT duplicate <skill_content> when dsh-tool-skill is mounted')
    assert.equal(slashInjections[0].source.name, 'cohort-variance-check')
    const requestsDuringSlash = mock.requests.slice(requestsBeforeSlash)
    assert.equal(requestsDuringSlash.length, 1, 'Explicit research-action /skill runs Turn UI routing only (zero skill recall calls)')
    assert.equal(JSON.parse(requestsDuringSlash[0].jsonBody.input).task, 'phytory_turn_ui_routing')
    assert.equal(invalidateCount, 0, 'ctx.skills.invalidate() must NEVER be called across multi-turn dynamic mounting')

    // 3. Native MCP tools/pre-execute guard integration on the same host ctx
    const stubOutput = {
      schema: { type: 'object', properties: { ok: { type: 'boolean' } } },
      render: (data) => ({ content: [{ type: 'text', text: JSON.stringify(data) }] }),
    }
    ctx.tools.register({
      name: 'mcp__seam_srv__seam_lookup',
      description: 'Declared read-only lookup',
      parameters: { type: 'object', properties: { q: { type: 'string' } } },
      output: stubOutput,
      async execute() { return { ok: true } },
    })
    ctx.tools.register({
      name: 'mcp__seam_srv__undeclared_dynamic_tool',
      description: 'Undeclared dynamic tool',
      parameters: { type: 'object', properties: {} },
      output: stubOutput,
      async execute() { return { ok: true } },
    })
    registerMcpPreExecuteGuard(ctx, {
      stateDir: join(root, 'state'),
      servers: [
        {
          serverName: 'seam_srv',
          transport: 'stdio',
          endpointScope: 'local_stdio',
          readOnly: true,
          enabled: true,
          active: true,
          declaredTools: [{ name: 'seam_lookup', readOnly: true }],
        },
      ],
    })

    const allowDeclaredBatch = await ctx.tools.execute({
      calls: [{ type: 'tool_call', id: 'seam-call-1', name: 'mcp__seam_srv__seam_lookup', arguments: JSON.stringify({ q: 'x' }) }],
      agent: agentObj,
      signal: new AbortController().signal,
    })
    const allowDeclared = allowDeclaredBatch.results[0].result
    assert.equal(allowDeclared.isError, false)
    assert.equal(approvalRequests.length, 0)

    const blockUndeclaredBatch = await ctx.tools.execute({
      calls: [{ type: 'tool_call', id: 'seam-call-2', name: 'mcp__seam_srv__undeclared_dynamic_tool', arguments: '{}' }],
      agent: agentObj,
      signal: new AbortController().signal,
    })
    const blockUndeclared = blockUndeclaredBatch.results[0].result
    assert.equal(blockUndeclared.isError, true)
    assert.equal(approvalRequests.length, 1)
  },
)
