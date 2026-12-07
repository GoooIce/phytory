import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  apply as applyDomainModeScopePlugin,
} from './domain-mode-scope-plugin.mjs'
import { registerDomainPackMcpPreExecuteGuard } from './domain-pack-mcp.mjs'
import { createDomainPackHostRuntime } from './domain-pack-runtime.mjs'
import {
  DYNAMIC_SKILL_AUDIT_PATH,
  DYNAMIC_SKILL_MOUNT_PATH,
  createDynamicSkillMountingFetchHandler,
  createDynamicSkillMountingHandler,
  createDynamicSkillMountingService,
} from './dynamic-skill-mounting.mjs'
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

async function createSyntheticDomainPack(root, {
  packId = 'neutral-pack',
  presetId = 'neutral-mode',
  skillMounting = 'dynamic',
  skillCount = 4,
  extraSkills = [],
  quickTasks = [],
  writeSkillFilesFor = null,
} = {}) {
  const packDir = join(root, packId)
  await mkdir(join(packDir, 'indexes'), { recursive: true })

  const skills = []
  for (let i = 1; i <= skillCount; i += 1) {
    const num = String(i).padStart(3, '0')
    const name = `neutral-skill-${num}`
    const groupIdx = ((i - 1) % 27) + 1
    const entry = {
      name,
      path: `skills/${name}/SKILL.md`,
      role: 'research-action',
      description: `Detailed instructions for neutral skill ${num} covering subdomain ${groupIdx} workflows.`,
      invocationPolicy: 'composable',
      disableModelInvocation: false,
      group: `subdomain-${String(groupIdx).padStart(2, '0')}`,
      groupLabel: `子域 ${groupIdx}`,
      routeSummary: `中性技能 ${num} 路由摘要，用于子域 ${groupIdx} 的结构化分析。`,
      titleZh: `中性技能 ${num}`,
    }
    skills.push(entry)
    if (!writeSkillFilesFor || writeSkillFilesFor.has(name)) {
      const skillDir = join(packDir, 'skills', name)
      await mkdir(skillDir, { recursive: true })
      await writeFile(
        join(skillDir, 'SKILL.md'),
        `---\nname: ${name}\ndescription: ${entry.description}\n---\n\n# ${name}\n\nExecute step-by-step protocol ${num}.\n`,
        'utf8',
      )
    }
  }

  for (const extra of extraSkills) {
    skills.push(extra)
    const skillDir = join(packDir, 'skills', extra.name)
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
    await writeFile(join(skillDir, 'SKILL.md'), fmLines.join('\n'), 'utf8')
  }

  await writeFile(
    join(packDir, 'indexes', 'skills.json'),
    JSON.stringify({ schemaVersion: 1, skills }, null, 2),
    'utf8',
  )
  await writeFile(
    join(packDir, 'indexes', 'quick-tasks.json'),
    JSON.stringify({ schemaVersion: 1, quickTasks }, null, 2),
    'utf8',
  )

  return {
    packDir,
    extensionEntry: {
      id: packId,
      name: `Pack ${packId}`,
      packVersionDir: packDir,
      domainMode: {
        presetId,
        name: `Mode ${presetId}`,
        description: 'Neutral domain mode for testing.',
        basePreset: 'standard',
        skillMounting,
      },
      skillsIndexPath: 'indexes/skills.json',
      quickTasksIndexPath: 'indexes/quick-tasks.json',
    },
  }
}

test('Priority 1/2/3: explicit /<name>, builtin presets, and greetings/acks skip decision engine in 0ms', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-dyn-skill-p123-'))
  t.after(async () => {
    await rm(root, { recursive: true, force: true })
  })

  const mock = await startMockDecisionServer(t, (_req, res) => {
    res.writeHead(500, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: 'should not be called' }))
  })

  const { extensionEntry } = await createSyntheticDomainPack(root, {
    skillCount: 2,
    extraSkills: [
      {
        name: 'gated-slot-skill',
        path: 'skills/gated-slot-skill/SKILL.md',
        role: 'research-action',
        description: 'Requires missing dataset slot.',
        invocationPolicy: 'composable',
        disableModelInvocation: false,
        group: 'audit',
        groupLabel: '审计',
        requiredDatasetSlots: ['ref-slot'],
      },
      {
        name: 'user-only-gate',
        path: 'skills/user-only-gate/SKILL.md',
        role: 'research-action',
        description: 'User-only manual gate skill.',
        invocationPolicy: 'user-only',
        disableModelInvocation: true,
        group: 'audit',
        groupLabel: '审计',
      },
    ],
    quickTasks: [
      {
        id: 'qt-check',
        group: 'subdomain-01',
        groupLabel: '子域 1',
        title: 'Quick Check',
        displayPrompt: 'Run quick check',
        inputMode: 'topic',
        entrySkill: 'neutral-skill-001',
      },
    ],
  })
  const staticPack = await createSyntheticDomainPack(root, {
    packId: 'static-pack',
    presetId: 'static-mode',
    skillMounting: 'static',
    skillCount: 1,
  })
  const runtime = createDomainPackHostRuntime({ domainExtensions: [extensionEntry, staticPack.extensionEntry] })
  t.after(() => runtime.dispose())
  await runtime.loadCatalog()

  const auditFile = join(root, 'audit', 'dynamic-skills.jsonl')
  const service = createDynamicSkillMountingService(
    createMockCtx({ magpieBaseUrl: mock.baseOrigin, apiKey: 'sk-secret-do-not-log' }),
    { domainRuntime: runtime, auditFile, getBindingsForPack: () => ({}) },
  )

  // Priority 1: explicit /<name> mounts ready domain skill directly (even if quickTaskId was also passed)
  const slashRes = await service.mountForTurn({
    agentPreset: 'neutral-mode',
    prompt: '/neutral-skill-001 please inspect this table',
    quickTaskId: 'qt-check',
  })
  assert.equal(slashRes.phase, 'mounted')
  assert.equal(slashRes.routeKind, 'explicit_slash')
  assert.equal(slashRes.driver, 'local')
  assert.deepEqual(slashRes.mountedSkills.map((s) => s.id), ['neutral-skill-001'])
  assert.equal(slashRes.reasonCode, 'explicit_slash')

  // Priority 1: explicit /user-only-gate IS allowed when explicitly invoked by user
  const userOnlySlash = await service.mountForTurn({
    agentPreset: 'neutral-mode',
    prompt: 'Run /user-only-gate now',
  })
  assert.equal(userOnlySlash.phase, 'mounted')
  assert.equal(userOnlySlash.routeKind, 'explicit_slash')
  assert.deepEqual(userOnlySlash.mountedSkills.map((s) => s.id), ['user-only-gate'])

  // Priority 1: explicit /gated-slot-skill blocked when dataset slot is unready
  const unreadySlash = await service.mountForTurn({
    agentPreset: 'neutral-mode',
    prompt: '/gated-slot-skill check dataset',
  })
  assert.equal(unreadySlash.phase, 'skipped')
  assert.equal(unreadySlash.routeKind, 'explicit_slash')
  assert.deepEqual(unreadySlash.mountedSkills, [])
  assert.equal(unreadySlash.reasonCode, 'explicit_slash_dataset_unready')

  // Priority 2: builtin presets & non-dynamic pack return idle/none with zero requests
  for (const preset of ['standard', 'ptc', 'minimal', 'cordis', 'static-mode']) {
    const builtinRes = await service.mountForTurn({
      agentPreset: preset,
      prompt: 'Analyze the matrix and compare groups',
      quickTaskId: 'qt-check',
    })
    assert.equal(builtinRes.phase, 'idle', `preset ${preset}`)
    assert.equal(builtinRes.routeKind, 'none', `preset ${preset}`)
    assert.equal(builtinRes.driver, 'local', `preset ${preset}`)
    assert.deepEqual(builtinRes.mountedSkills, [])
  }

  // Priority 3: greetings / ultra-short acks skip locally with zero requests
  for (const ack of ['好的', '继续', '谢谢', '收到', 'ok', 'thanks', 'got it']) {
    const ackRes = await service.mountForTurn({
      agentPreset: 'neutral-mode',
      prompt: ack,
    })
    assert.equal(ackRes.phase, 'skipped', `ack ${ack}`)
    assert.equal(ackRes.routeKind, 'local_skip', `ack ${ack}`)
    assert.equal(ackRes.driver, 'local', `ack ${ack}`)
    assert.deepEqual(ackRes.mountedSkills, [])
  }

  assert.equal(mock.requests.length, 0, 'Priorities 1/2/3 must make ZERO external HTTP calls')
})

test('Priority 5: 584-skill catalog runs 5 parallel Stage-1 batches in 1 RTT, refines Top-5 in Stage-2 -> 1..3 mounted skills & 0o600 redacted JSONL audit', async (t) => {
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

        // Return candidates from batches 0, 2, 4 (plus a hallucination to verify filtering)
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
  const { extensionEntry } = await createSyntheticDomainPack(root, {
    skillCount: 584,
    writeSkillFilesFor: targetFiles,
  })
  const runtime = createDomainPackHostRuntime({ domainExtensions: [extensionEntry] })
  t.after(() => runtime.dispose())
  await runtime.loadCatalog()

  const auditFile = join(root, 'audit', 'dynamic-skills.jsonl')
  const service = createDynamicSkillMountingService(
    createMockCtx({ magpieBaseUrl: mock.baseOrigin, apiKey: secretKey }),
    { domainRuntime: runtime, auditFile },
  )

  const result = await service.mountForTurn({
    sessionId: 'sess-584',
    turnKey: 'req-584-1',
    agentPreset: 'neutral-mode',
    prompt: canaryPrompt,
  })

  assert.equal(result.ok, true)
  assert.equal(result.phase, 'mounted')
  assert.equal(result.routeKind, 'two_stage')
  assert.equal(result.driver, 'decisions')
  assert.equal(result.reasonCode, 'ok')
  assert.deepEqual(result.mountedSkills.map((s) => s.id), ['neutral-skill-012', 'neutral-skill-580'])
  assert.equal(typeof result.injectionToken, 'string')

  // Verify 5 parallel batches of [120, 120, 120, 120, 104] executed concurrently in 1 RTT
  assert.equal(stage1BatchesSeen.length, 5)
  assert.deepEqual(
    stage1BatchesSeen.sort((a, b) => a.batchIndex - b.batchIndex).map((b) => b.candidateCount),
    [120, 120, 120, 120, 104],
  )
  assert.ok(maxConcurrentStage1 >= 4, `expected parallel Stage-1 execution, got maxConcurrent=${maxConcurrentStage1}`)

  // Verify discovery GET /v1/models ran at most once
  const modelGets = mock.requests.filter((r) => r.method === 'GET' && r.url === '/v1/models')
  assert.equal(modelGets.length, 1)

  // Verify Stage-2 received Top-5 deduplicated candidates with full description (and zero hallucinations)
  assert.ok(stage2Request)
  assert.equal(stage2Request.candidates.length, 5)
  assert.equal(stage2Request.candidates.some((c) => c.name === 'hallucinated-ghost-skill'), false)
  assert.ok(stage2Request.candidates[0].description.includes('Detailed instructions for neutral skill'))

  // Verify atomic 0o600 redacted JSONL audit file
  const fileStat = await stat(auditFile)
  assert.equal(fileStat.mode & 0o777, 0o600)
  const rawAudit = await readFile(auditFile, 'utf8')
  assert.equal(rawAudit.includes(canaryPrompt), false, 'canary prompt must NEVER appear in audit log')
  assert.equal(rawAudit.includes('CANARY_PRIVATE_PROMPT'), false)
  assert.equal(rawAudit.includes(secretKey), false, 'secret API key must NEVER appear in audit log')
  const lines = rawAudit.trim().split('\n')
  assert.equal(lines.length, 1)
  const parsedLine = JSON.parse(lines[0])
  assert.deepEqual(Object.keys(parsedLine).sort(), [
    'agentPreset',
    'driver',
    'durationMs',
    'mountedSkillIds',
    'phase',
    'reasonCode',
    'routeKind',
    'timestamp',
  ])
  assert.deepEqual(parsedLine.mountedSkillIds, ['neutral-skill-012', 'neutral-skill-580'])
  assert.equal(parsedLine.routeKind, 'two_stage')
  assert.equal(parsedLine.phase, 'mounted')
})

test('Priority 4: Quick Task skips Stage-1, guarantees entrySkill, narrows conditionalSkills <= 3, attaches deliverables/stopConditions, and retains entrySkill on 2,500ms timeout', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-dyn-skill-qt-'))
  t.after(async () => {
    await rm(root, { recursive: true, force: true })
  })

  let mode = 'match'
  const tasksSeen = []
  const mock = await startMockDecisionServer(t, async (record, res) => {
    if (record.method === 'GET' && record.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        data: [{ id: 'router-fast', kind: 'decision', native_endpoints: ['/v1/decisions'] }],
      }))
      return
    }
    const parsedInput = JSON.parse(record.jsonBody.input)
    tasksSeen.push(parsedInput.task)
    if (mode === 'timeout') {
      await new Promise((r) => setTimeout(r, 400))
      if (!res.writableEnded) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ answers: {} }))
      }
      return
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({
      answers: {
        'mount_neutral-skill-002': { probability: 0.92 },
        'mount_neutral-skill-003': { probability: 0.88 },
        'mount_neutral-skill-004': { probability: 0.75 },
      },
    }))
  })

  const { extensionEntry } = await createSyntheticDomainPack(root, {
    skillCount: 10,
    quickTasks: [
      {
        id: 'qt-synthesis',
        group: 'subdomain-01',
        groupLabel: '子域 1',
        title: 'Synthesis Task',
        displayPrompt: 'Run structured synthesis with QC and provenance.',
        inputMode: 'data',
        entrySkill: 'neutral-skill-001',
        conditionalSkills: [
          { skill: 'neutral-skill-002', when: 'When QC metrics are requested' },
          { skill: 'neutral-skill-003', when: 'When provenance audit is needed' },
          { skill: 'neutral-skill-004', when: 'When extra formatting is needed' },
        ],
        deliverables: ['Structured report', 'Evidence gap table'],
        stopConditions: ['Stop once report and gap table are verified'],
      },
    ],
  })
  const runtime = createDomainPackHostRuntime({ domainExtensions: [extensionEntry] })
  t.after(() => runtime.dispose())
  await runtime.loadCatalog()

  const service = createDynamicSkillMountingService(
    createMockCtx({ magpieBaseUrl: mock.baseOrigin }),
    {
      domainRuntime: runtime,
      auditFile: join(root, 'audit.jsonl'),
      quickTaskTimeoutMs: 120,
    },
  )

  // Normal match: Stage-1 never runs; entrySkill + top 2 conditional skills = 3 total cap
  const res = await service.mountForTurn({
    agentPreset: 'neutral-mode',
    prompt: 'Run structured synthesis with QC and provenance and formatting',
    quickTaskId: 'qt-synthesis',
  })
  assert.equal(res.phase, 'mounted')
  assert.equal(res.routeKind, 'quick_task_narrow')
  assert.equal(res.driver, 'decisions')
  assert.deepEqual(res.mountedSkills.map((s) => s.id), [
    'neutral-skill-001',
    'neutral-skill-002',
    'neutral-skill-003',
  ])
  assert.deepEqual(res.deliverables, ['Structured report', 'Evidence gap table'])
  assert.deepEqual(res.stopConditions, ['Stop once report and gap table are verified'])
  assert.deepEqual(tasksSeen, ['phytory_quick_task_conditional_routing'])

  // Timeout: fail-open AND still retain entrySkill + deliverables/stopConditions
  mode = 'timeout'
  const timeoutRes = await service.mountForTurn({
    agentPreset: 'neutral-mode',
    prompt: 'Run structured synthesis with QC',
    quickTaskId: 'qt-synthesis',
  })
  assert.equal(timeoutRes.phase, 'mounted')
  assert.equal(timeoutRes.routeKind, 'quick_task_narrow')
  assert.equal(timeoutRes.driver, 'fallback')
  assert.deepEqual(timeoutRes.mountedSkills.map((s) => s.id), ['neutral-skill-001'])
  assert.match(timeoutRes.reasonCode, /timeout/)
  assert.deepEqual(timeoutRes.deliverables, ['Structured report', 'Evidence gap table'])
  assert.deepEqual(timeoutRes.stopConditions, ['Stop once report and gap table are verified'])
})

test('Free-form no-match, timeout fail-open, HTTP 429/500, invalid JSON, and ctx.llm fallback all obey fail-open', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-dyn-skill-err-'))
  t.after(async () => {
    await rm(root, { recursive: true, force: true })
  })

  let serverBehavior = 'no_match'
  const mock = await startMockDecisionServer(t, async (record, res) => {
    if (record.method === 'GET' && record.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        data: [{ id: 'router-fast', kind: 'decision', native_endpoints: ['/v1/decisions'] }],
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
    if (serverBehavior === 'rate_limit') {
      res.writeHead(429, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: 'rate limited' }))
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

  const { extensionEntry } = await createSyntheticDomainPack(root, { skillCount: 3 })
  const runtime = createDomainPackHostRuntime({ domainExtensions: [extensionEntry] })
  t.after(() => runtime.dispose())
  await runtime.loadCatalog()

  const service = createDynamicSkillMountingService(
    createMockCtx({ magpieBaseUrl: mock.baseOrigin }),
    {
      domainRuntime: runtime,
      auditFile: join(root, 'audit.jsonl'),
      stage1TimeoutMs: 100,
      stage2TimeoutMs: 100,
      totalTimeoutMs: 160,
    },
  )

  // 1. Free-form explicit no-match -> phase: 'none'
  serverBehavior = 'no_match'
  const noneRes = await service.mountForTurn({
    agentPreset: 'neutral-mode',
    prompt: 'Explain the general history of scientific method',
  })
  assert.equal(noneRes.phase, 'none')
  assert.equal(noneRes.routeKind, 'two_stage')
  assert.deepEqual(noneRes.mountedSkills, [])

  // 2. HTTP 429 -> fail_open
  serverBehavior = 'rate_limit'
  const rlRes = await service.mountForTurn({
    agentPreset: 'neutral-mode',
    prompt: 'Run analysis protocol on experiment 1',
  })
  assert.equal(rlRes.phase, 'fail_open')
  assert.deepEqual(rlRes.mountedSkills, [])
  assert.equal(rlRes.reasonCode, 'upstream_http_429')

  // 3. Invalid JSON -> fail_open
  serverBehavior = 'invalid_json'
  const badJsonRes = await service.mountForTurn({
    agentPreset: 'neutral-mode',
    prompt: 'Run analysis protocol on experiment 2',
  })
  assert.equal(badJsonRes.phase, 'fail_open')
  assert.deepEqual(badJsonRes.mountedSkills, [])
  assert.equal(badJsonRes.reasonCode, 'invalid_json')

  // 4. Timeout -> fail_open
  serverBehavior = 'timeout'
  const toRes = await service.mountForTurn({
    agentPreset: 'neutral-mode',
    prompt: 'Run analysis protocol on experiment 3',
  })
  assert.equal(toRes.phase, 'fail_open')
  assert.deepEqual(toRes.mountedSkills, [])
  assert.match(toRes.reasonCode, /timeout/)

  // 5. Magpie unconfigured -> automatic fallback to ctx.llm lightweight JSON
  let llmCallCount = 0
  const mockLlm = createMockLlm(({ options }) => {
    llmCallCount += 1
    const userText = options.messages[0].content[0].text
    const parsed = JSON.parse(userText)
    if (parsed.task === 'phytory_dynamic_skill_stage1_recall') {
      return JSON.stringify({ candidates: [{ name: 'neutral-skill-002', score: 0.93 }] })
    }
    return JSON.stringify({ shouldMount: true, skills: ['neutral-skill-002'] })
  })
  const llmService = createDynamicSkillMountingService(
    createMockCtx({ llm: mockLlm.llm }),
    { domainRuntime: runtime, auditFile: join(root, 'audit-llm.jsonl') },
  )
  const llmRes = await llmService.mountForTurn({
    agentPreset: 'neutral-mode',
    prompt: 'Perform subdomain 2 structured analysis',
  })
  assert.equal(llmRes.phase, 'mounted')
  assert.equal(llmRes.driver, 'llm')
  assert.deepEqual(llmRes.mountedSkills.map((s) => s.id), ['neutral-skill-002'])
  assert.equal(llmCallCount, 2)
})

test('HTTP routes POST /thoughtdag/api/domain-skills/mount & GET /audit enforce origin fence, redact paths, and support one-shot staging without double-deciding', async (t) => {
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
    if (parsedInput.task === 'phytory_quick_task_conditional_routing') {
      res.end(JSON.stringify({
        answers: { 'mount_neutral-skill-002': { probability: 0.91 } },
      }))
      return
    }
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
        { name: 'should_mount', probability: 0.93 },
        { name: 'skill_1', choice: 'neutral-skill-001' },
      ],
    }))
  })

  const { packDir, extensionEntry } = await createSyntheticDomainPack(root, {
    skillCount: 3,
    quickTasks: [
      {
        id: 'qt-http',
        group: 'subdomain-01',
        groupLabel: '子域 1',
        title: 'HTTP Quick Task',
        displayPrompt: 'Check table structure and run QC.',
        inputMode: 'topic',
        entrySkill: 'neutral-skill-001',
        conditionalSkills: [
          { skill: 'neutral-skill-002', when: 'When QC is requested' },
        ],
        deliverables: ['QC table'],
        stopConditions: ['Stop after QC table is emitted'],
      },
    ],
  })
  const realPackDir = await realpath(packDir)
  const runtime = createDomainPackHostRuntime({ domainExtensions: [extensionEntry] })
  t.after(() => runtime.dispose())
  await runtime.loadCatalog()

  const auditFile = join(root, 'audit-http.jsonl')
  const ctx = createMockCtx({ magpieBaseUrl: mock.baseOrigin })
  const service = createDynamicSkillMountingService(ctx, { domainRuntime: runtime, auditFile })
  runtime.setDynamicSkillMountingService(service)

  const nodeHandler = createDynamicSkillMountingHandler(ctx, {}, service)
  const fetchHandler = createDynamicSkillMountingFetchHandler(ctx, {}, service)

  // Cross-site request blocked
  const forbidden = await apiJson(
    nodeHandler,
    `/thoughtdag${DYNAMIC_SKILL_MOUNT_PATH}`,
    {
      method: 'POST',
      body: { agentPreset: 'neutral-mode', prompt: 'test' },
      headers: { origin: 'https://evil.example' },
    },
  )
  assert.equal(forbidden.status, 403)

  const forbiddenFetch = await fetchHandler(
    makeFetchReq('POST', DYNAMIC_SKILL_MOUNT_PATH, { agentPreset: 'neutral-mode', prompt: 'test' }, {
      'sec-fetch-site': 'cross-site',
    }),
  )
  assert.equal(forbiddenFetch.status, 403)

  // Fetch fence enforces Host, Origin, method allowlist, prototype-pollution rejection, and streaming 413 cancellation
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

  // Valid POST /thoughtdag/api/domain-skills/mount for quick task
  const originalPrompt = 'Check table structure and run QC on sample-42'
  const mountRes = await apiJson(
    nodeHandler,
    `/thoughtdag${DYNAMIC_SKILL_MOUNT_PATH}`,
    {
      method: 'POST',
      body: {
        sessionId: 'sess-http-1',
        turnKey: 'rpc-http-1',
        agentPreset: 'neutral-mode',
        prompt: originalPrompt,
        quickTaskId: 'qt-http',
      },
    },
  )
  assert.equal(mountRes.status, 200)
  assert.equal(mountRes.json.ok, true)
  assert.equal(mountRes.json.phase, 'mounted')
  assert.equal(mountRes.json.routeKind, 'quick_task_narrow')
  assert.deepEqual(mountRes.json.mountedSkills.map((s) => s.id), ['neutral-skill-001', 'neutral-skill-002'])
  assert.deepEqual(mountRes.json.deliverables, ['QC table'])
  assert.deepEqual(mountRes.json.stopConditions, ['Stop after QC table is emitted'])
  assert.equal(typeof mountRes.json.injectionToken, 'string')

  // Must NEVER leak filesystem paths or prompt text in HTTP JSON response
  const rawResp = JSON.stringify(mountRes.json)
  assert.equal(rawResp.includes(packDir), false)
  assert.equal(rawResp.includes(realPackDir), false)
  assert.equal(rawResp.includes(originalPrompt), false)
  assert.equal(decisionCalls, 1)

  // Mount domain-mode-scope-plugin and fire agent/pre-step -> consumes staged injection with ZERO extra decision calls!
  const listeners = []
  let invalidateCalls = 0
  const scopeCtx = {
    get(name) {
      if (name === 'skills') {
        return {
          registerProvider() { return () => {} },
          invalidate() { invalidateCalls += 1 },
          invalidateCache() { invalidateCalls += 1 },
        }
      }
      if (name === 'systemPrompt') return { section() {} }
      return undefined
    },
    on(event, fn, options) {
      listeners.push({ event, fn, options })
      return () => {}
    },
  }

  applyDomainModeScopePlugin(scopeCtx, {
    domainRuntime: runtime,
    packId: 'neutral-pack',
    packName: 'Pack neutral-pack',
    presetId: 'neutral-mode',
    basePreset: 'standard',
    skillMounting: 'dynamic',
  })

  const preStepHook = listeners.find((l) => l.event === 'agent/pre-step')
  assert.ok(preStepHook, 'domain-mode-scope-plugin must register agent/pre-step hook for dynamic domain mode')

  const originalUserMsg = Object.freeze({
    id: 'u-1',
    role: 'user',
    source: Object.freeze({ kind: 'user', rpcId: 'rpc-http-1' }),
    content: Object.freeze([Object.freeze({ type: 'text', text: originalPrompt })]),
  })

  const preStepOut = await preStepHook.fn(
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
  assert.equal(invalidateCalls, 0, 'dynamic skill mounting must NEVER call ctx.skills.invalidate()')
  assert.equal(preStepOut.kind, 'enter')
  // Original user prompt message remains byte-for-byte untouched at index 0
  assert.equal(preStepOut.messages[0], originalUserMsg)
  assert.equal(preStepOut.messages[0].content[0].text, originalPrompt)

  const injected = preStepOut.messages.slice(1)
  assert.equal(injected.length, 3, '2 skills + 1 quick_task_guidance')
  assert.equal(injected[0].source.kind, 'skill-invocation')
  assert.equal(injected[0].source.name, 'neutral-skill-001')
  assert.ok(injected[0].content[0].text.includes('<skill_content name="neutral-skill-001">'))
  assert.ok(injected[0].content[0].text.includes(join(realPackDir, 'skills', 'neutral-skill-001')))
  assert.equal(injected[1].source.name, 'neutral-skill-002')
  assert.ok(injected[2].content[0].text.includes('<quick_task_guidance id="qt-http">'))
  assert.ok(injected[2].content[0].text.includes('- QC table'))
  assert.ok(injected[2].content[0].text.includes('- Stop after QC table is emitted'))

  // Step 2 (tool-use continuation with NO user message) must NOT inject or call decision engine
  const step2Out = await preStepHook.fn(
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

  // Direct headless Turn 2 (WITHOUT calling POST /mount first) still mounts dynamically on the fly!
  const turn2Prompt = 'Analyze another dataset directly without pre-staging'
  const turn2UserMsg = Object.freeze({
    id: 'u-2',
    role: 'user',
    source: Object.freeze({ kind: 'user', rpcId: 'rpc-http-2' }),
    content: Object.freeze([Object.freeze({ type: 'text', text: turn2Prompt })]),
  })
  const turn2Out = await preStepHook.fn(
    {
      agent: { id: 'sess-http-1', session: { id: 'sess-http-1' } },
      messages: [turn2UserMsg],
      turn: 2,
      step: 1,
      signal: new AbortController().signal,
    },
    async () => ({ kind: 'enter', messages: [turn2UserMsg] }),
  )
  assert.equal(decisionCalls, 3, 'headless Turn 2 runs Stage-1 + Stage-2 directly')
  assert.equal(turn2Out.messages[0].content[0].text, turn2Prompt)
  assert.equal(turn2Out.messages.length, 2)
  assert.equal(turn2Out.messages[1].source.kind, 'skill-invocation')
  assert.equal(turn2Out.messages[1].source.name, 'neutral-skill-001')

  // Verify GET /api/domain-skills/audit via Fetch handler returns redacted entries only
  const auditFetchResp = await fetchHandler(makeFetchReq('GET', `${DYNAMIC_SKILL_AUDIT_PATH}?limit=10`))
  assert.equal(auditFetchResp.status, 200)
  const auditJson = await auditFetchResp.json()
  assert.equal(auditJson.ok, true)
  assert.equal(auditJson.entries.length, 2)
  assert.equal(JSON.stringify(auditJson).includes(originalPrompt), false)
  assert.equal(JSON.stringify(auditJson).includes(turn2Prompt), false)
})

test('Hallucinated and dataset-unready skill IDs & HTTP 500 fail open without injecting invalid skills; custom SystemOne omits credentials', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-dyn-skill-edge-'))
  t.after(async () => {
    await rm(root, { recursive: true, force: true })
  })

  let mode = 'hallucinated_stage2'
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
    if (mode === 'http_500') {
      res.writeHead(500, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: 'internal failure' }))
      return
    }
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
    // Stage-2 hallucinates nonexistent & dataset-unready skill IDs
    res.end(JSON.stringify({
      answers: [
        { name: 'should_mount', probability: 0.95 },
        { name: 'skill_1', choice: 'nonexistent-hallucinated-skill' },
        { name: 'skill_2', choice: 'unready-dataset-skill' },
      ],
    }))
  })

  const { extensionEntry } = await createSyntheticDomainPack(root, {
    skillCount: 2,
    extraSkills: [
      {
        name: 'unready-dataset-skill',
        path: 'skills/unready-dataset-skill/SKILL.md',
        role: 'research-action',
        description: 'Needs unbound slot.',
        invocationPolicy: 'composable',
        disableModelInvocation: false,
        group: 'audit',
        groupLabel: '审计',
        requiredDatasetSlots: ['missing-slot'],
      },
    ],
  })
  const runtime = createDomainPackHostRuntime({ domainExtensions: [extensionEntry] })
  t.after(() => runtime.dispose())
  await runtime.loadCatalog()

  const service = createDynamicSkillMountingService(
    createMockCtx({ magpieBaseUrl: mock.baseOrigin, apiKey: 'sk-do-not-send-to-systemone' }),
    { domainRuntime: runtime, auditFile: join(root, 'audit-edge.jsonl'), getBindingsForPack: () => ({}) },
  )

  const hallucinatedRes = await service.mountForTurn({
    agentPreset: 'neutral-mode',
    prompt: 'Evaluate audit metrics',
  })
  assert.equal(hallucinatedRes.phase, 'fail_open')
  assert.deepEqual(hallucinatedRes.mountedSkills, [])
  assert.equal(hallucinatedRes.reasonCode, 'hallucinated_skill_filtered')

  mode = 'http_500'
  const err500Res = await service.mountForTurn({
    agentPreset: 'neutral-mode',
    prompt: 'Evaluate audit metrics again',
  })
  assert.equal(err500Res.phase, 'fail_open')
  assert.deepEqual(err500Res.mountedSkills, [])
  assert.equal(err500Res.reasonCode, 'upstream_http_500')

  // Custom SystemOne path mounts cleanly without leaking host credentials
  const s1Res = await service.mountForTurn({
    agentPreset: 'neutral-mode',
    prompt: 'Run protocol via custom SystemOne',
    strategy: 'custom_systemone',
    customEndpoint: mock.baseOrigin,
  })
  assert.equal(s1Res.phase, 'mounted')
  assert.equal(s1Res.driver, 'systemone')
  assert.deepEqual(s1Res.mountedSkills.map((s) => s.id), ['neutral-skill-001'])
  assert.equal(sawSystemOneAuthHeader, false)
})

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

function locateDshHarnessPkg() {
  const candidates = []
  if (typeof process.env.PHYTORY_DSH_NODE_MODULES === 'string' && process.env.PHYTORY_DSH_NODE_MODULES.trim()) {
    candidates.push(join(resolve(process.env.PHYTORY_DSH_NODE_MODULES.trim()), '@deepseek-ai', 'dsh', 'package.json'))
  }
  candidates.push(join(REPO_ROOT, '.build', 'dsh-runtime', 'node_modules', '@deepseek-ai', 'dsh', 'package.json'))
  // When running inside a secondary git worktree, also probe the main checkout's `.build/dsh-runtime`
  try {
    const dotGit = join(REPO_ROOT, '.git')
    if (existsSync(dotGit)) {
      const content = readFileSync(dotGit, 'utf8')
      const match = /^gitdir:\s*(.+)$/m.exec(content)
      if (match) {
        const gitDir = resolve(REPO_ROOT, match[1].trim())
        const commonDirFile = join(gitDir, 'commondir')
        if (existsSync(commonDirFile)) {
          const commonDir = resolve(gitDir, readFileSync(commonDirFile, 'utf8').trim())
          candidates.push(join(dirname(commonDir), '.build', 'dsh-runtime', 'node_modules', '@deepseek-ai', 'dsh', 'package.json'))
        }
      }
    }
  } catch { /* ignore */ }
  const npx = join(homedir(), '.npm', '_npx')
  if (existsSync(npx)) {
    for (const dir of readdirSync(npx)) {
      candidates.push(join(npx, dir, 'node_modules', '@deepseek-ai', 'dsh', 'package.json'))
    }
  }
  for (const pkg of candidates) {
    if (!existsSync(pkg)) continue
    try {
      if (JSON.parse(readFileSync(pkg, 'utf8')).name === '@deepseek-ai/dsh') return pkg
    } catch { /* ignore */ }
  }
  return null
}

const dshHarnessPkg = locateDshHarnessPkg()

test(
  'real Cordis + @deepseek-ai/dsh-skill + @deepseek-ai/dsh-tool-skill + @deepseek-ai/dsh-llm: per-turn injection deduplicates explicit /<name>, preserves user prompt & Output Citation truth source, and never calls ctx.skills.invalidate()',
  { skip: !dshHarnessPkg && 'dsh runtime package not installed' },
  async (t) => {
    const require = createRequire(dshHarnessPkg)
    const { Context } = await import(require.resolve('@deepseek-ai/cordis'))
    const { createScope } = await import(require.resolve('@deepseek-ai/dsh-scope'))
    const { default: SkillRegistry, renderSkillContent } = await import(require.resolve('@deepseek-ai/dsh-skill'))
    const { createUserMessage } = await import(require.resolve('@deepseek-ai/dsh-llm'))
    const ToolSkill = await import(require.resolve('@deepseek-ai/dsh-tool-skill'))

    const root = await mkdtemp(join(tmpdir(), 'dsh-real-dyn-skill-'))
    const { packDir, extensionEntry } = await createSyntheticDomainPack(root, { skillCount: 3 })
    const runtime = createDomainPackHostRuntime({ domainExtensions: [extensionEntry] })
    const ctx = new Context()
    t.after(async () => {
      runtime.dispose()
      await ctx.fiber.dispose()
      await rm(root, { recursive: true, force: true })
    })

    const realPackDir = await realpath(packDir)
    const wsDir = join(root, 'workspace')
    await mkdir(wsDir, { recursive: true })
    await runtime.loadCatalog()

    // Minimal services needed by dsh-tool-skill
    const registeredTools = new Map()
    ctx.provide('agents', {})
    ctx.provide('tools', {
      register(def) {
        registeredTools.set(def.name, def)
        return () => registeredTools.delete(def.name)
      },
      get(name) {
        return registeredTools.get(name)
      },
    })
    ctx.provide('workingDirectory', {
      async ensure() { return wsDir },
    })
    await ctx.plugin(SkillRegistry)

    // Spy on ctx.skills.invalidate / invalidateCache to prove ZERO calls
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
            { name: 'has_relevant_skill', probability: 0.91 },
            { name: 'candidate_1', choice: 'neutral-skill-002', probability: 0.91 },
          ],
        }))
        return
      }
      res.end(JSON.stringify({
        answers: [
          { name: 'should_mount', probability: 0.94 },
          { name: 'skill_1', choice: 'neutral-skill-002' },
        ],
      }))
    })

    const mockHostCtx = createMockCtx({ magpieBaseUrl: mock.baseOrigin })
    const service = createDynamicSkillMountingService(mockHostCtx, {
      domainRuntime: runtime,
      auditFile: join(root, 'audit-real.jsonl'),
      renderSkillContent,
      createUserMessage,
    })
    runtime.setDynamicSkillMountingService(service)

    const domainKey = {
      id: 'sess-real-1',
      session: {
        id: 'sess-real-1',
        seq: 0,
        surface: { nodes: [] },
        eventAt() { return undefined },
      },
    }
    const domainScope = createScope(ctx, domainKey)

    // Mount real @deepseek-ai/dsh-tool-skill BEFORE our domain-mode-scope-plugin (same order as domain-pack-runtime.mjs!)
    await domainScope.ctx.plugin(ToolSkill)
    applyDomainModeScopePlugin(domainScope.ctx, {
      domainRuntime: runtime,
      packId: 'neutral-pack',
      packName: 'Pack neutral-pack',
      presetId: 'neutral-mode',
      basePreset: 'standard',
      skillMounting: 'dynamic',
    })

    // Reset spy counter after one-time preset provider registration; per-turn mounting must trigger 0 invalidations!
    invalidateCount = 0

    // 1. Free-form turn: stage via service, then run real Cordis waterfall('agent/pre-step')
    const rawPrompt = 'Compare subdomain 2 sample variance without modifying this text.'
    const mountRes = await service.mountForTurn({
      sessionId: 'sess-real-1',
      turnKey: 'rpc-real-1',
      agentPreset: 'neutral-mode',
      prompt: rawPrompt,
    })
    assert.equal(mountRes.phase, 'mounted')
    assert.deepEqual(mountRes.mountedSkills.map((s) => s.id), ['neutral-skill-002'])

    const userMsg = createUserMessage({
      content: [{ type: 'text', text: rawPrompt }],
      source: { kind: 'user', rpcId: 'rpc-real-1' },
    })
    const step1Decision = await domainScope.ctx.waterfall(
      'agent/pre-step',
      {
        agent: domainKey,
        messages: [userMsg],
        turn: 1,
        step: 1,
        signal: new AbortController().signal,
      },
      async () => ({ kind: 'enter', messages: [userMsg] }),
    )

    assert.equal(step1Decision.kind, 'enter')
    // Original user prompt byte-for-byte intact
    const userEvents = step1Decision.messages.filter((m) => m.source?.kind === 'user')
    assert.equal(userEvents.length, 1)
    assert.equal(userEvents[0].content[0].text, rawPrompt)
    // Exactly 1 injected <skill_content> message with readonly pack resourceBase & zero <available_skills> catalog
    const skillInvocations = step1Decision.messages.filter((m) => m.source?.kind === 'skill-invocation')
    assert.equal(skillInvocations.length, 1)
    assert.equal(skillInvocations[0].source.name, 'neutral-skill-002')
    assert.ok(skillInvocations[0].content[0].text.includes('<skill_content name="neutral-skill-002">'))
    assert.ok(skillInvocations[0].content[0].text.includes(join(realPackDir, 'skills', 'neutral-skill-002')))
    const catalogMsgs = step1Decision.messages.filter((m) => m.source?.kind === 'skill-catalog')
    assert.equal(catalogMsgs.length, 0, 'dynamic domain skills must emit ZERO turn-1 <available_skills> catalog')

    // Verify Output Citation truth source isolation: when persisted as session events, ONLY source.kind==='user' forms a turn question
    const simulatedSessionLog = [
      ...step1Decision.messages.map((msg, idx) => ({
        type: 'user/message',
        seq: idx + 1,
        data: msg,
      })),
      {
        type: 'assistant/message',
        seq: step1Decision.messages.length + 1,
        data: { message: { id: 'a-1', role: 'assistant', content: [{ type: 'text', text: 'Observed variance summary.' }] } },
      },
    ]
    const citationUserQuestions = simulatedSessionLog
      .filter((ev) => ev.type === 'user/message' && (ev.data?.source?.kind ?? 'user') === 'user')
      .map((ev) => ev.data.content[0].text)
    assert.deepEqual(citationUserQuestions, [rawPrompt])
    const citationAnswers = simulatedSessionLog
      .filter((ev) => ev.type === 'assistant/message')
      .map((ev) => ev.data.message.content[0].text)
    assert.deepEqual(citationAnswers, ['Observed variance summary.'])

    // 2. Explicit `/neutral-skill-001` alongside real dsh-tool-skill -> ZERO duplicate <skill_content>, ZERO extra decision HTTP calls!
    const requestsBeforeSlash = mock.requests.length
    const slashPrompt = '/neutral-skill-001 inspect input columns'
    await service.mountForTurn({
      sessionId: 'sess-real-1',
      turnKey: 'rpc-real-2',
      agentPreset: 'neutral-mode',
      prompt: slashPrompt,
    })
    const slashUserMsg = createUserMessage({
      content: [{ type: 'text', text: slashPrompt }],
      source: { kind: 'user', rpcId: 'rpc-real-2' },
    })
    const step2Decision = await domainScope.ctx.waterfall(
      'agent/pre-step',
      {
        agent: domainKey,
        messages: [slashUserMsg],
        turn: 2,
        step: 1,
        signal: new AbortController().signal,
      },
      async () => ({ kind: 'enter', messages: [slashUserMsg] }),
    )
    const slashInjections = step2Decision.messages.filter((m) => m.source?.kind === 'skill-invocation')
    assert.equal(slashInjections.length, 1, 'explicit /name must NOT duplicate <skill_content> when dsh-tool-skill is mounted')
    assert.equal(slashInjections[0].source.name, 'neutral-skill-001')
    assert.equal(mock.requests.length, requestsBeforeSlash)
    assert.equal(invalidateCount, 0, 'ctx.skills.invalidate() must NEVER be called across multi-turn dynamic mounting')
  },
)

test('Canvas & brand-new Session /mount followed by handleDynamicSkillPreStep with fresh rpcId consumes staged decision once (zero double-deciding)', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-dyn-skill-staging-e2e-'))
  t.after(async () => {
    await rm(root, { recursive: true, force: true })
  })

  let decisionCalls = 0
  const mock = await startMockDecisionServer(t, async (record, res) => {
    if (record.method === 'GET' && record.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ data: [{ id: 'mock-decider', kind: 'decision', native_endpoints: ['/v1/decisions'] }] }))
      return
    }
    if (record.method === 'POST' && record.url === '/v1/decisions') {
      decisionCalls += 1
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        answers: { 'mount_neutral-skill-002': { probability: 0.91 } },
        usage: { prompt_tokens: 40, completion_tokens: 10 },
      }))
      return
    }
    res.writeHead(404)
    res.end()
  })

  const { extensionEntry } = await createSyntheticDomainPack(root, {
    skillCount: 3,
    quickTasks: [
      {
        id: 'qt-e2e',
        group: 'subdomain-01',
        groupLabel: '子域 1',
        title: 'E2E 快捷任务',
        displayPrompt: 'Run QC on dataset.',
        inputMode: 'topic',
        entrySkill: 'neutral-skill-001',
        conditionalSkills: [
          { skill: 'neutral-skill-002', when: 'When QC is requested' },
          { skill: 'neutral-skill-003', when: 'When deep inspection is requested' },
        ],
        deliverables: ['QC summary report'],
        stopConditions: ['Stop once QC summary is validated'],
      },
    ],
  })
  const runtime = createDomainPackHostRuntime({ domainExtensions: [extensionEntry] })
  t.after(() => runtime.dispose())
  await runtime.loadCatalog()

  const service = createDynamicSkillMountingService(
    createMockCtx({ magpieBaseUrl: mock.baseOrigin }),
    { domainRuntime: runtime, auditFile: join(root, 'audit.jsonl') },
  )
  runtime.setDynamicSkillMountingService(service)
  const nodeHandler = createDynamicSkillMountingHandler(createMockCtx({ magpieBaseUrl: mock.baseOrigin }), { domainRuntime: runtime }, service)
  const preStepHandler = service.createPreStepHandler({ presetId: 'neutral-mode' })

  // 1) Canvas turn: POST /mount with sessionId (no turnKey) -> agent/pre-step with fresh rpcId
  const canvasPrompt = 'Run canvas quick task QC on dataset alpha'
  const canvasMountRes = await apiJson(nodeHandler, `/thoughtdag${DYNAMIC_SKILL_MOUNT_PATH}`, {
    method: 'POST',
    body: {
      sessionId: 'sess-canvas-1',
      agentPreset: 'neutral-mode',
      prompt: canvasPrompt,
      quickTaskId: 'qt-e2e',
    },
  })
  assert.equal(canvasMountRes.status, 200)
  assert.equal(canvasMountRes.json.phase, 'mounted')
  assert.equal(canvasMountRes.json.routeKind, 'quick_task_narrow')
  assert.equal(decisionCalls, 1)

  const canvasUserMsg = Object.freeze({
    id: 'u-canvas-1',
    role: 'user',
    source: Object.freeze({ kind: 'user', rpcId: 'rpc-canvas-fresh-99' }),
    content: Object.freeze([Object.freeze({ type: 'text', text: canvasPrompt })]),
  })
  const canvasPreStep = await preStepHandler(
    {
      agent: { id: 'sess-canvas-1', session: { id: 'sess-canvas-1' } },
      messages: [canvasUserMsg],
      signal: new AbortController().signal,
    },
    async () => ({ kind: 'enter', messages: [canvasUserMsg] }),
  )
  assert.equal(decisionCalls, 1, 'Canvas turn must consume staged entry with ZERO re-deciding')
  const canvasInjected = canvasPreStep.messages.slice(1)
  assert.deepEqual(
    canvasInjected.map((m) => m.source.name),
    ['neutral-skill-001', 'neutral-skill-002', 'quick-task:qt-e2e'],
  )
  assert.ok(canvasInjected[2].content[0].text.includes('- QC summary report'))
  assert.ok(canvasInjected[2].content[0].text.includes('- Stop once QC summary is validated'))

  // 2) Brand-new Session turn: POST /mount BEFORE sessionId exists (no sessionId, no turnKey)
  //    followed by agent/pre-step with newly created sessionId & fresh rpcId
  const sessionPrompt = 'Run brand-new session quick task QC on dataset beta'
  const sessionMountRes = await apiJson(nodeHandler, `/thoughtdag${DYNAMIC_SKILL_MOUNT_PATH}`, {
    method: 'POST',
    body: {
      agentPreset: 'neutral-mode',
      prompt: sessionPrompt,
      quickTaskId: 'qt-e2e',
    },
  })
  assert.equal(sessionMountRes.status, 200)
  assert.equal(sessionMountRes.json.phase, 'mounted')
  assert.equal(decisionCalls, 2)

  const sessionUserMsg = Object.freeze({
    id: 'u-session-1',
    role: 'user',
    source: Object.freeze({ kind: 'user', rpcId: 'rpc-session-fresh-42' }),
    content: Object.freeze([Object.freeze({ type: 'text', text: sessionPrompt })]),
  })
  const sessionPreStep = await preStepHandler(
    {
      agent: { id: 'sess-brand-new-42', session: { id: 'sess-brand-new-42' } },
      messages: [sessionUserMsg],
      signal: new AbortController().signal,
    },
    async () => ({ kind: 'enter', messages: [sessionUserMsg] }),
  )
  assert.equal(decisionCalls, 2, 'Brand-new Session turn must consume staged entry with ZERO re-deciding')
  const sessionInjected = sessionPreStep.messages.slice(1)
  assert.deepEqual(
    sessionInjected.map((m) => m.source.name),
    ['neutral-skill-001', 'neutral-skill-002', 'quick-task:qt-e2e'],
  )
  assert.ok(sessionInjected[2].content[0].text.includes('- QC summary report'))
  assert.ok(sessionInjected[2].content[0].text.includes('- Stop once QC summary is validated'))

  // 3) Strict one-shot consumption: replaying the same prompt must NOT find a leftover staged entry
  assert.equal(service.stagedCount(), 0)
  const replay = service.consumeStagedInjection({
    presetId: 'neutral-mode',
    sessionId: 'sess-brand-new-42',
    turnKey: 'rpc-session-fresh-42',
    promptText: sessionPrompt,
  })
  assert.equal(replay, null)

  // 4) Even if a caller staged with sessionId === null and a client turnKey before session creation,
  //    exact turnKey matches first, and missing pre-step turnKey falls back by (presetId, promptHash).
  await service.mountForTurn({
    agentPreset: 'neutral-mode',
    turnKey: 'client-pre-session-key',
    prompt: 'Pre-session prompt with client turnKey',
    quickTaskId: 'qt-e2e',
  })
  assert.equal(decisionCalls, 3)
  const consumedWithoutPreStepTurnKey = service.consumeStagedInjection({
    presetId: 'neutral-mode',
    sessionId: 'sess-brand-new-99',
    turnKey: null,
    promptText: 'Pre-session prompt with client turnKey',
  })
  assert.ok(consumedWithoutPreStepTurnKey, 'rec.sessionId === null must match when pre-step has no turnKey')
  assert.equal(consumedWithoutPreStepTurnKey.quickTaskGuidance?.quickTaskId, 'qt-e2e')
})

test(
  'cross-seam baseline: POST /mount -> fresh rpcId agent/pre-step -> scoped tools/pre-execute enforces declared read-only auto-allow and fails closed on undeclared or cross-preset calls',
  { skip: !dshHarnessPkg && 'dsh runtime package not installed' },
  async (t) => {
    const require = createRequire(dshHarnessPkg)
    const { Context } = await import(require.resolve('@deepseek-ai/cordis'))
    const { bindScopeParent, createScope } = await import(require.resolve('@deepseek-ai/dsh-scope'))
    const { createUserMessage } = await import(require.resolve('@deepseek-ai/dsh-llm'))
    const { renderSkillContent } = await import(require.resolve('@deepseek-ai/dsh-skill'))
    const { default: SystemPrompt } = await import(require.resolve('@deepseek-ai/dsh-system-prompt'))
    const { default: ToolRuntime } = await import(require.resolve('@deepseek-ai/dsh-tools'))

    const root = await mkdtemp(join(tmpdir(), 'dsh-cross-seam-baseline-'))
    t.after(() => rm(root, { recursive: true, force: true }))

    const mock = await startMockDecisionServer(t, (record, res) => {
      if (record.method === 'GET' && record.url === '/v1/models') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ data: [{ id: 'mock-decider', kind: 'decision', native_endpoints: ['/v1/decisions'] }] }))
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        answers: { 'mount_neutral-skill-002': { probability: 0.92 } },
        usage: { prompt_tokens: 30, completion_tokens: 8 },
      }))
    })

    const { extensionEntry } = await createSyntheticDomainPack(root, {
      skillCount: 2,
      quickTasks: [
        {
          id: 'qt-seam',
          group: 'subdomain-01',
          groupLabel: '子域 1',
          title: '跨接缝回归任务',
          displayPrompt: 'Run cross-seam verification.',
          inputMode: 'topic',
          entrySkill: 'neutral-skill-001',
          conditionalSkills: [{ skill: 'neutral-skill-002', when: 'When verification is requested' }],
        },
      ],
    })
    extensionEntry.mcpServers = [
      {
        serverName: 'seam_srv',
        transport: 'stdio',
        endpointScope: 'local_stdio',
        requiresRemoteAuthorization: false,
        runtime: 'node',
        entry: 'mcp/stub.mjs',
        readOnly: true,
        enabled: true,
        remoteAuthorized: false,
        active: true,
        declaredTools: [{ name: 'seam_lookup', readOnly: true, summary: 'Read-only lookup' }],
      },
    ]

    const runtime = createDomainPackHostRuntime({ domainExtensions: [extensionEntry] })
    t.after(() => runtime.dispose())
    await runtime.loadCatalog()

    const ctx = new Context()
    t.after(async () => { await ctx.fiber.dispose() })
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    const approvalRequests = []
    ctx.provide('approval', {
      async request(req) {
        approvalRequests.push(req)
        return 'rejected'
      },
    })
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
    const domainPresetKey = { id: 'neutral-mode', preset: 'neutral-mode' }
    const standardPresetKey = { id: 'standard', preset: 'standard' }
    const domainScope = createScope(ctx, domainPresetKey)
    const standardScope = createScope(ctx, standardPresetKey)

    const service = createDynamicSkillMountingService(
      createMockCtx({ magpieBaseUrl: mock.baseOrigin }),
      {
        domainRuntime: runtime,
        auditFile: join(root, 'dynamic-audit.jsonl'),
        renderSkillContent,
        createUserMessage,
      },
    )
    runtime.setDynamicSkillMountingService(service)
    const mountHandler = createDynamicSkillMountingHandler(
      createMockCtx({ magpieBaseUrl: mock.baseOrigin }),
      { domainRuntime: runtime },
      service,
    )

    registerDomainPackMcpPreExecuteGuard(ctx, {
      domainRuntime: runtime,
      stateDir: join(root, 'state'),
    })
    registerDomainPackMcpPreExecuteGuard(domainScope.ctx, {
      domainRuntime: runtime,
      presetId: 'neutral-mode',
      stateDir: join(root, 'state'),
    })
    applyDomainModeScopePlugin(domainScope.ctx, {
      domainRuntime: runtime,
      packId: 'neutral-pack',
      packName: 'Pack neutral-pack',
      presetId: 'neutral-mode',
      basePreset: 'standard',
      skillMounting: 'dynamic',
    })

    // 1. Stage via HTTP /mount (no turnKey, matching frontend pre-submit)
    const promptText = 'Run cross-seam verification on neutral sample.'
    const mountRes = await apiJson(mountHandler, `/thoughtdag${DYNAMIC_SKILL_MOUNT_PATH}`, {
      method: 'POST',
      body: {
        sessionId: 'sess-seam-1',
        agentPreset: 'neutral-mode',
        prompt: promptText,
        quickTaskId: 'qt-seam',
      },
    })
    assert.equal(mountRes.status, 200)
    assert.equal(mountRes.json.phase, 'mounted')

    // 2. Real Cordis agent/pre-step with a fresh rpcId consumes staged entry once
    const domainAgent = {
      id: 'sess-seam-1',
      session: { id: 'sess-seam-1', preset: 'neutral-mode' },
      ctx: null,
    }
    const domainAgentScope = createScope(ctx, domainAgent)
    domainAgent.ctx = domainAgentScope.ctx
    bindScopeParent(domainAgent, domainPresetKey)

    const userMsg = createUserMessage({
      content: [{ type: 'text', text: promptText }],
      source: { kind: 'user', rpcId: 'rpc-fresh-seam-77' },
    })
    const stepOut = await domainScope.ctx.waterfall(
      'agent/pre-step',
      {
        agent: domainAgent,
        messages: [userMsg],
        turn: 1,
        step: 1,
        signal: new AbortController().signal,
      },
      async () => ({ kind: 'enter', messages: [userMsg] }),
    )
    assert.equal(stepOut.kind, 'enter')
    assert.deepEqual(
      stepOut.messages.filter((m) => m.source?.kind === 'skill-invocation').map((m) => m.source.name),
      ['neutral-skill-001', 'neutral-skill-002'],
    )
    assert.equal(service.stagedCount(), 0)

    // 3. Real dsh-tools execute + tools/pre-execute guard on the same domain agent vs standard agent
    const allowDeclared = await ctx.tools.execute({
      callId: 'seam-call-1',
      name: 'mcp__seam_srv__seam_lookup',
      arguments: { q: 'x' },
      agent: domainAgent,
      signal: new AbortController().signal,
    })
    assert.equal(allowDeclared.isError, false)
    assert.equal(approvalRequests.length, 0, 'declared local stdio readOnly tool must auto-allow in domain preset')

    const blockUndeclared = await ctx.tools.execute({
      callId: 'seam-call-2',
      name: 'mcp__seam_srv__undeclared_dynamic_tool',
      arguments: {},
      agent: domainAgent,
      signal: new AbortController().signal,
    })
    assert.equal(blockUndeclared.isError, true)
    assert.equal(approvalRequests.length, 1, 'undeclared dynamic tool must fail closed to approval')

    const standardAgent = {
      id: 'sess-std-1',
      session: { id: 'sess-std-1', preset: 'standard' },
      ctx: null,
    }
    const standardAgentScope = createScope(ctx, standardAgent)
    standardAgent.ctx = standardAgentScope.ctx
    bindScopeParent(standardAgent, standardPresetKey)

    const blockCrossPreset = await ctx.tools.execute({
      callId: 'seam-call-3',
      name: 'mcp__seam_srv__seam_lookup',
      arguments: { q: 'x' },
      agent: standardAgent,
      signal: new AbortController().signal,
    })
    assert.equal(blockCrossPreset.isError, true)
    assert.equal(approvalRequests.length, 2, 'cross-preset domain MCP call in standard mode must fail closed to approval')
    assert.ok(standardScope)
  },
)
