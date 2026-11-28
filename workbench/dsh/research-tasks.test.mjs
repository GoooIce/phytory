import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import { createResearchTasks, DEFAULT_RESEARCH_TASK_PROTOCOL, registerResearchTaskProtocol } from './research-tasks.mjs'
import { buildConsultationPrompt, CONSULTATION_PROTOCOL } from '../../packages/workbench-protocols/src/research-consultation-schema.mjs'
import { createConsultationProtocol } from '../../packages/workbench-protocols/src/research-consultation.mjs'
import { disposeTask, guardTaskCall } from '../../packages/workbench-protocols/src/task-control.mjs'

function registerSyntheticInvestigationProtocol() {
  const disposeDefault = registerResearchTaskProtocol(DEFAULT_RESEARCH_TASK_PROTOCOL, {
    protocol: DEFAULT_RESEARCH_TASK_PROTOCOL,
    admissionFields: [],
    identityFields: [],
    validateAdmission(body) {
      if (body.datasetVersion !== undefined || body.compareExplanations !== undefined) {
        throw new Error('invalid synthetic domain admission')
      }
      return {}
    },
    expectedPreset() { return 'example-domain-research' },
    onIdle() { return false },
  })
  const disposeInvestigation = registerResearchTaskProtocol('investigation.v1', {
    protocol: 'investigation.v1',
    admissionFields: ['datasetVersion', 'compareExplanations'],
    identityFields: ['datasetVersion', 'compareExplanations'],
    validateAdmission(body) {
      if (
        body.protocol !== 'investigation.v1' ||
        typeof body.promptText !== 'string' ||
        !body.promptText.trim() ||
        typeof body.datasetVersion !== 'string' ||
        !body.datasetVersion.trim() ||
        (body.compareExplanations !== undefined && typeof body.compareExplanations !== 'boolean')
      ) {
        throw new Error('invalid investigation admission')
      }
      return {
        protocol: body.protocol,
        promptText: body.promptText,
        datasetVersion: body.datasetVersion,
        ...(body.compareExplanations === true ? { compareExplanations: true } : {}),
      }
    },
    expectedPreset(record) {
      return record?.compareExplanations ? 'example-domain-comparison' : 'example-domain-investigation'
    },
    status() { return { investigation: { protocol: 'investigation.v1', closed: false, outcome: null, artifacts: [] } } },
    onIdle() { return false },
  })
  return () => { disposeInvestigation(); disposeDefault() }
}

function request(method, path, body, headers = {}) {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))])
  req.method = method
  req.url = '/thoughtdag/api/research-tasks' + path
  req.headers = { host: 'localhost:3080', origin: 'http://localhost:3080', ...headers }
  return req
}
async function call(handler, req) {
  const res = { writeHead(code) { this.status = code }, end(body) { this.body = JSON.parse(body) } }
  await handler(req, res)
  return res
}
function host(defaultPreset = 'standard') {
  const agents = new Map()
  const agent = { id: 'session-1', status: 'idle', session: {}, cancel(cause) { this.cause = cause } }
  agents.set(agent.id, agent)
  return {
    agent, agents,
    ctx: {
      agents: { get: (id) => agents.get(id) },
      sessionController: { async resolveAgent(id) { return { agent: agents.get(id) } } },
      sessionProjections: { stateOf(_session, key) {
        if (key === 'agentPreset') return defaultPreset
        if (key === 'turnBoundary') return { openTurnStartSeq: null, lastTurn: 0 }
        if (key === 'inbox') return { 'next-step': [], 'next-turn': [] }
      } },
    },
  }
}

test('base host without domain adapters defaults to standard preset and rejects investigation.v1', async () => {
  const root = await mkdtemp(join(tmpdir(), 'research-tasks-base-'))
  try {
    const { ctx } = host('standard')
    const handler = createResearchTasks(ctx, { admissionsRoot: root, useGlobalProtocolRegistry: false })
    assert.equal((await call(handler, request('POST', '/admit', {
      taskId: 'inv-unregistered', sessionId: 'session-1', requestId: 'req-1',
      protocol: 'investigation.v1', promptText: 'x', datasetVersion: 'v1',
    }))).status, 400)
    const admitted = await call(handler, request('POST', '/admit', {
      taskId: 'base-1', sessionId: 'session-1', requestId: 'req-2', maxCalls: 2, deadlineMs: 10000,
    }))
    assert.equal(admitted.status, 200)
    assert.equal(admitted.body.status, 'active')
    await call(handler, request('POST', '/base-1/cancel', { sessionId: 'session-1', requestId: 'req-2' }))
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('admission binds identity, is idempotent, and restart cannot readmit a blank session', async t => {
  t.after(registerSyntheticInvestigationProtocol())
  const root = await mkdtemp(join(tmpdir(), 'research-tasks-'))
  try {
    const { ctx } = host('example-domain-research')
    const handler = createResearchTasks(ctx, { admissionsRoot: root })
    const payload = { taskId: 'task-1', sessionId: 'session-1', requestId: 'request-1', maxCalls: 3, deadlineMs: 10000 }
    const admitted = await call(handler, request('POST', '/admit', payload))
    assert.equal(admitted.status, 200)
    assert.equal(admitted.body.status, 'active')
    assert.equal((await call(handler, request('POST', '/admit', payload))).body.taskId, 'task-1')
    assert.equal((await call(handler, request('POST', '/admit', { ...payload, requestId: 'other' }))).status, 409)
    const restarted = createResearchTasks(ctx, { admissionsRoot: root })
    assert.equal((await call(restarted, request('GET', '/task-1?sessionId=session-1'))).body.status, 'unknown')
    assert.equal((await call(restarted, request('POST', '/admit', payload))).status, 409)
    assert.equal((await call(handler, request('POST', '/task-1/cancel', { sessionId: 'session-1', requestId: 'request-1' }))).body.status, 'cancelled')
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('admission rejects foreign origin, legacy preset, and mismatched task identity', async () => {
  const root = await mkdtemp(join(tmpdir(), 'research-tasks-'))
  try {
    const { ctx, agents } = host()
    const handler = createResearchTasks(ctx, { admissionsRoot: root })
    const payload = { taskId: 'task-2', sessionId: 'session-1', requestId: 'request-2' }
    assert.equal((await call(handler, request('POST', '/admit', payload, { origin: 'http://attacker.example' }))).status, 403)
    assert.equal((await call(handler, request('POST', '/admit', payload, { origin: 'https://localhost:3080' }))).status, 403)
    assert.equal((await call(handler, request('POST', '/admit', payload, { origin: undefined }))).status, 403)
    const stateOf = ctx.sessionProjections.stateOf
    ctx.sessionProjections.stateOf = (session, key) => key === 'agentPreset' ? 'relation-agent' : stateOf(session, key)
    assert.equal((await call(handler, request('POST', '/admit', payload))).status, 409)
    ctx.sessionProjections.stateOf = stateOf
    assert.equal((await call(handler, request('POST', '/admit', payload))).status, 200)
    const second = { id: 'session-2', status: 'idle', session: {}, cancel() {} }
    agents.set(second.id, second)
    assert.equal((await call(handler, request('GET', '/task-2?sessionId=session-2'))).status, 409)
    assert.equal((await call(handler, request('POST', '/task-2/cancel', { sessionId: 'session-1', requestId: 'wrong' }))).status, 409)
    await call(handler, request('POST', '/task-2/cancel', { sessionId: 'session-1', requestId: 'request-2' }))
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('native idle without a result terminates only when no question remains pending', async () => {
  const root = await mkdtemp(join(tmpdir(), 'research-tasks-'))
  try {
    const { ctx, agent } = host()
    const listeners = new Map()
    ctx.on = (name, fn) => { listeners.set(name, fn); return () => listeners.delete(name) }
    const stateOf = ctx.sessionProjections.stateOf
    let pending = true
    ctx.sessionProjections.stateOf = (session, key) => key === 'userQuestions'
      ? { inheritedEventCount: 0, timed: true, questions: { active: pending ? [{ callId: 'q1' }] : [], settled: [] } } : stateOf(session, key)
    const handler = createResearchTasks(ctx, { admissionsRoot: root })
    const payload = { taskId: 'task-3', sessionId: 'session-1', requestId: 'request-3', deadlineMs: 100 }
    await call(handler, request('POST', '/admit', payload))
    listeners.get('agent/status')({ agent, status: 'running' })
    listeners.get('agent/status')({ agent, status: 'idle' })
    assert.equal((await call(handler, request('GET', '/task-3?sessionId=session-1'))).body.status, 'active')
    pending = false
    listeners.get('agent/status')({ agent, status: 'running' })
    listeners.get('agent/status')({ agent, status: 'idle' })
    const stopped = (await call(handler, request('GET', '/task-3?sessionId=session-1'))).body
    assert.equal(stopped.status, 'no_result')
    await new Promise((resolve) => setTimeout(resolve, 140))
    assert.equal((await call(handler, request('GET', '/task-3?sessionId=session-1'))).body.elapsedMs, stopped.elapsedMs)
    assert.equal(agent.cause, undefined)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('concurrent identical admission of a cold session is idempotent', async () => {
  const root = await mkdtemp(join(tmpdir(), 'research-tasks-'))
  try {
    const { ctx, agent, agents } = host()
    agents.delete(agent.id)
    ctx.sessionController.resolveAgent = async () => {
      await new Promise((resolve) => setTimeout(resolve, 10))
      agents.set(agent.id, agent)
      return { agent }
    }
    const handler = createResearchTasks(ctx, { admissionsRoot: root })
    const payload = { taskId: 'task-race', sessionId: 'session-1', requestId: 'request-race' }
    const [a, b] = await Promise.all([
      call(handler, request('POST', '/admit', payload)),
      call(handler, request('POST', '/admit', payload)),
    ])
    assert.equal(a.status, 200)
    assert.equal(b.status, 200)
    await call(handler, request('POST', '/task-race/cancel', { sessionId: 'session-1', requestId: 'request-race' }))
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('host disposal clears an admitted agent timer after its scoped plugin has unwound', async () => {
  const root = await mkdtemp(join(tmpdir(), 'research-tasks-'))
  try {
    const { ctx, agent, agents } = host()
    const listeners = new Map()
    ctx.on = (name, fn) => { listeners.set(name, fn); return () => listeners.delete(name) }
    const handler = createResearchTasks(ctx, { admissionsRoot: root })
    const payload = { taskId: 'task-disposed', sessionId: 'session-1', requestId: 'request-disposed', deadlineMs: 25 }
    assert.equal((await call(handler, request('POST', '/admit', payload))).status, 200)
    agents.delete(agent.id)
    listeners.get('agent/disposed')?.({ agent })
    await new Promise((resolve) => setTimeout(resolve, 60))
    assert.equal(agent.cause, undefined)
    const { taskStatus } = await import('../../packages/workbench-protocols/src/task-control.mjs')
    assert.equal(taskStatus(agent, 'task-disposed').status, 'disposed')
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('missing native question projection reports unknown until an explicit cancellation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'research-tasks-'))
  try {
    const { ctx, agent } = host()
    const listeners = new Map()
    ctx.on = (name, fn) => { listeners.set(name, fn); return () => listeners.delete(name) }
    const handler = createResearchTasks(ctx, { admissionsRoot: root })
    const payload = { taskId: 'task-unknown', sessionId: 'session-1', requestId: 'request-unknown' }
    await call(handler, request('POST', '/admit', payload))
    listeners.get('agent/status')({ agent, status: 'running' })
    listeners.get('agent/status')({ agent, status: 'idle' })
    assert.equal((await call(handler, request('GET', '/task-unknown?sessionId=session-1'))).body.status, 'unknown')
    const cancelled = await call(handler, request('POST', '/task-unknown/cancel', { sessionId: 'session-1', requestId: 'request-unknown' }))
    assert.equal(cancelled.body.status, 'cancelled')
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('native user cancellation is not reported as a completed no-result task', async () => {
  const root = await mkdtemp(join(tmpdir(), 'research-tasks-'))
  try {
    const { ctx, agent } = host()
    const listeners = new Map()
    ctx.on = (name, fn) => { listeners.set(name, fn); return () => listeners.delete(name) }
    const stateOf = ctx.sessionProjections.stateOf
    ctx.sessionProjections.stateOf = (session, key) => key === 'userQuestions'
      ? { inheritedEventCount: 0, timed: true, questions: { active: [], settled: [] } } : stateOf(session, key)
    const handler = createResearchTasks(ctx, { admissionsRoot: root })
    const payload = { taskId: 'task-stop', sessionId: 'session-1', requestId: 'request-stop' }
    await call(handler, request('POST', '/admit', payload))
    listeners.get('agent/status')({ agent, status: 'running' })
    listeners.get('session/event')?.(agent.session, { type: 'turn/end', data: { reason: { kind: 'aborted', reason: { kind: 'user' } } } })
    listeners.get('agent/status')({ agent, status: 'idle' })
    assert.equal((await call(handler, request('GET', '/task-stop?sessionId=session-1'))).body.status, 'cancelled')
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('investigation admission pins protocol, original input, version and fresh native preset without replay', async t => {
  t.after(registerSyntheticInvestigationProtocol())
  const root = await mkdtemp(join(tmpdir(), 'investigation-admission-'))
  const { ctx } = host()
  const stateOf = ctx.sessionProjections.stateOf
  ctx.sessionProjections.stateOf = (session, key) => key === 'agentPreset' ? 'example-domain-investigation' : stateOf(session, key)
  const handler = createResearchTasks(ctx, { admissionsRoot: root })
  const payload = { taskId: 'investigation-1', sessionId: 'session-1', requestId: 'request-1',
    protocol: 'investigation.v1', promptText: '研究实际目标', datasetVersion: 'frozen-v1', maxCalls: 20, deadlineMs: 10000 }
  try {
    assert.equal((await call(handler, request('POST', '/admit', { ...payload, protocol: 'future' }))).status, 400)
    assert.equal((await call(handler, request('POST', '/admit', { ...payload, goal: 'foreign-goal' }))).status, 400)
    assert.equal((await call(handler, request('POST', '/admit', { ...payload, promptText: '' }))).status, 400)
    const admitted = await call(handler, request('POST', '/admit', payload))
    assert.equal(admitted.status, 200)
    assert.equal(admitted.body.investigation.protocol, 'investigation.v1')
    assert.equal((await call(handler, request('POST', '/admit', { ...payload, promptText: 'changed' }))).status, 409)
    assert.equal((await call(handler, request('POST', '/admit', { ...payload, datasetVersion: 'changed' }))).status, 409)
    assert.equal((await call(handler, request('POST', '/admit', payload))).status, 200)
    assert.equal((await call(createResearchTasks(ctx, { admissionsRoot: root }), request('GET', '/investigation-1?sessionId=session-1'))).body.status, 'unknown')
  } finally {
    await call(handler, request('POST', '/investigation-1/cancel', { sessionId: 'session-1', requestId: 'request-1' }))
    await rm(root, { recursive: true, force: true })
  }
})

test('explanation comparison is a distinct explicit admission on its exact native preset', async t => {
  t.after(registerSyntheticInvestigationProtocol())
  const root = await mkdtemp(join(tmpdir(), 'comparison-admission-'))
  const { ctx } = host(); const stateOf = ctx.sessionProjections.stateOf
  let preset = 'example-domain-investigation'
  ctx.sessionProjections.stateOf = (session, key) => key === 'agentPreset' ? preset : stateOf(session, key)
  const handler = createResearchTasks(ctx, { admissionsRoot: root })
  const payload = { taskId: 'comparison-1', sessionId: 'session-1', requestId: 'request-1', protocol: 'investigation.v1',
    compareExplanations: true, promptText: '比较已有调整结果的不同解释', datasetVersion: 'frozen-v1', maxCalls: 24, deadlineMs: 10000 }
  try {
    assert.equal((await call(handler, request('POST', '/admit', payload))).status, 409)
    preset = 'example-domain-comparison'
    assert.equal((await call(handler, request('POST', '/admit', { ...payload, compareExplanations: 'true' }))).status, 400)
    assert.equal((await call(handler, request('POST', '/admit', { ...payload, protocol: undefined }))).status, 400)
    assert.equal((await call(handler, request('POST', '/admit', payload))).status, 200)
    assert.equal((await call(handler, request('POST', '/admit', payload))).status, 200)
    assert.equal((await call(handler, request('POST', '/admit', { ...payload, compareExplanations: false }))).status, 409)
  } finally {
    await call(handler, request('POST', '/comparison-1/cancel', { sessionId: 'session-1', requestId: 'request-1' }))
    await rm(root, { recursive: true, force: true })
  }
})

test('opportunity admission pins exact prompt and preset before creating a task', async () => {
  const { buildOpportunityPrompt } = await import('../../packages/workbench-protocols/src/research-opportunity-schema.mjs')
  const root = await mkdtemp(join(tmpdir(),'opportunity-admission-'))
  const {ctx} = host(), previous=ctx.sessionProjections.stateOf
  let preset='relation-research'
  ctx.sessionProjections.stateOf=(session,key)=>key==='agentPreset'?preset:previous(session,key)
  const handler=createResearchTasks(ctx,{admissionsRoot:root})
  const goal='研究目标',sourceUrl='https://example.org/paper'
  const payload={protocol:'research-opportunity.v1',taskId:'opp-1',sessionId:'session-1',requestId:'request-1',maxCalls:12,deadlineMs:10000,goal,sourceUrl,promptText:buildOpportunityPrompt({goal,sourceUrl})}
  try {
    assert.equal((await call(handler,request('POST','/admit',{...payload,promptText:'other'}))).status,400)
    assert.equal((await call(handler,request('POST','/admit',payload))).status,409)
    preset='research-opportunity'
    assert.equal((await call(handler,request('POST','/admit',payload))).status,200)
    assert.equal((await call(handler,request('POST','/admit',{...payload,goal:'other'}))).status,400)
    assert.equal((await call(handler,request('POST','/admit',payload))).status,200)
  } finally { await call(handler,request('POST','/opp-1/cancel',{sessionId:'session-1',requestId:'request-1'})); await rm(root,{recursive:true,force:true}) }
})

async function consultationHost(t) {
  const root = await mkdtemp(join(tmpdir(), 'consultation-admission-'))
  const { ctx, agent, agents } = host(), listeners = new Map(), events = []
  agent.session.snapshotEvents = () => structuredClone(events)
  ctx.on = (name, fn) => { listeners.set(name, fn); return () => listeners.delete(name) }
  const previous = ctx.sessionProjections.stateOf
  let preset = 'research-consultation'
  ctx.sessionProjections.stateOf = (session, key) => key === 'agentPreset' ? preset
    : key === 'userQuestions' ? { questions: { active: [] } } : previous(session, key)
  ctx.sessions = { async flush() { return true } }
  ctx.sessionPersistence = { async open() { return { header: { id: agent.id },
    async read() { return { events: structuredClone(events) } }, async close() {} } } }
  const handler = createResearchTasks(ctx, { admissionsRoot: root })
  const goal = '解释选中内容'
  const payload = { protocol: CONSULTATION_PROTOCOL, taskId: 'consultation-1', sessionId: agent.id,
    requestId: 'request-1', maxCalls: 3, deadlineMs: 10000, goal,
    promptText: buildConsultationPrompt({ goal, contextText: '原请求：衡水青贮；旧咨询：需核对用途；已有证据：n=120。' }) }
  t.after(async () => { disposeTask(agent); await rm(root, { recursive: true, force: true }) })
  const get = () => call(handler, request('GET', `/consultation-1?sessionId=${agent.id}`))
  async function finish() {
    agent.status = 'running'
    listeners.get('agent/status')({ agent, status: 'running' })
    events.push({ type: 'turn/start', seq: 1, data: { turn: 1 } },
      { type: 'user/message', seq: 2, data: { id: 'user-1', source: { kind: 'user', rpcId: payload.requestId },
        content: [{ type: 'text', text: payload.promptText }] } })
    const args = { result: { summary: '先核对用途与原始证据的适用条件。', limitations: ['本轮未检索或科学校验。'], nextSteps: [] } }
    const exec = { agent, name: 'finish_consultation', callId: 'finish-1', rootCallId: 'finish-1', arguments: args,
      signal: new AbortController().signal, concludeTurn() {} }
    events.push({ type: 'tool/call', seq: 3, data: { turn: 1, callId: exec.callId, name: exec.name, arguments: JSON.stringify(args) } })
    assert.equal(guardTaskCall(exec), undefined)
    const value = await createConsultationProtocol().buildTools(ctx)[0].execute(args, exec)
    return { exec, result: { value, isError: false } }
  }
  function idle() { agent.status = 'idle'; listeners.get('agent/status')({ agent, status: 'idle' }) }
  return { root, ctx, agent, agents, listeners, handler, payload, events, get, finish, idle,
    setPreset(value) { preset = value },
    admit: value => call(handler, request('POST', '/admit', value ?? payload)) }
}

test('consultation admission preserves the complete explicit context and exact durable record', async t => {
  const f = await consultationHost(t)
  for (const patch of [{ datasetVersion: 'ds1' }, { sourceUrl: 'https://example.org' }, { compareExplanations: false },
    { extra: true }, { protocol: 'consultation.v2' }, { goal: 'changed' }, { promptText: 'changed' }, { maxCalls: undefined }]) {
    assert.equal((await f.admit({ ...f.payload, ...patch })).status, 400)
  }
  f.setPreset('relation-research')
  assert.equal((await f.admit()).status, 409)
  f.setPreset('research-consultation')
  const admitted = await f.admit()
  assert.equal(admitted.status, 200)
  assert.equal(admitted.body.consultation.protocol, CONSULTATION_PROTOCOL)
  assert.equal(admitted.body.consultation.closed, false)
  assert.equal((await f.admit()).status, 200)
  const changed = { ...f.payload, promptText: f.payload.promptText + '\n不同的上下文' }
  assert.equal((await f.admit(changed)).status, 409)
  const [filename] = await readdir(join(f.root, 'tasks'))
  assert.deepEqual(JSON.parse(await readFile(join(f.root, 'tasks', filename), 'utf8')), f.payload)
})

test('successful native consultation finish becomes finished on idle without scientific products', async t => {
  const f = await consultationHost(t)
  assert.equal((await f.admit()).status, 200)
  const { exec, result } = await f.finish()
  f.listeners.get('tools/result')(exec, result)
  assert.equal((await f.get()).body.status, 'active')
  f.idle()
  const status = (await f.get()).body
  assert.equal(status.status, 'finished')
  assert.equal(status.calls, 1)
  assert.equal(status.consultation.closed, true)
  assert.deepEqual(status.consultation.publicationCallIds, ['finish-1'])
  assert.equal(status.investigation, undefined)
  assert.equal(status.opportunity, undefined)
  f.idle()
  assert.equal((await f.get()).body.elapsedMs, status.elapsedMs)
})

test('unvalidated finish and scientific submit cannot masquerade as consultation completion', async t => {
  const f = await consultationHost(t)
  await f.admit()
  f.listeners.get('agent/status')({ agent: f.agent, status: 'running' })
  for (const name of ['submit_answer', 'end_research', 'end_research_opportunity', 'finish_consultation']) {
    f.listeners.get('tools/result')({ agent: f.agent, name, callId: 'fake' }, { isError: false, value: { ok: true } })
  }
  f.idle()
  assert.equal((await f.get()).body.status, 'no_result')
})

for (const field of ['taskId', 'sessionId', 'requestId', 'userMessageId', 'turn', 'turnSeq', 'publicationCallId', 'result', 'isError', 'arguments']) {
  test(`consultation completion rejects mismatched ${field}`, async t => {
    const f = await consultationHost(t)
    await f.admit()
    const { exec, result } = await f.finish()
    if (field === 'result') result.value.result.summary = 'forged'
    else if (field === 'isError') result.isError = true
    else if (field === 'arguments') exec.arguments = {}
    else result.value.binding[field] = typeof result.value.binding[field] === 'number' ? 99 : 'foreign'
    f.listeners.get('tools/result')(exec, result)
    f.idle()
    assert.equal((await f.get()).body.status, 'unknown')
  })
}

test('explicit cancellation wins over a late successful consultation finish', async t => {
  const f = await consultationHost(t)
  await f.admit()
  const { exec, result } = await f.finish()
  const cancelled = await call(f.handler, request('POST', '/consultation-1/cancel', { sessionId: f.agent.id, requestId: 'request-1' }))
  assert.equal(cancelled.body.status, 'cancelled')
  f.listeners.get('tools/result')(exec, result)
  f.idle()
  assert.equal((await f.get()).body.status, 'cancelled')
})

test('unreadable native identity keeps a closed consultation unknown without disrupting result delivery', async t => {
  const f = await consultationHost(t)
  await f.admit()
  const { exec, result } = await f.finish()
  f.agent.session.snapshotEvents = () => { throw new Error('native read unavailable') }
  assert.doesNotThrow(() => f.listeners.get('tools/result')(exec, result))
  f.idle()
  assert.equal((await f.get()).body.status, 'unknown')
})
