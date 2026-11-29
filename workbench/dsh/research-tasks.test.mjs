import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import { createResearchTasks, DEFAULT_RESEARCH_TASK_PROTOCOL, registerResearchTaskProtocol } from './research-tasks.mjs'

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

test('retired consultation and opportunity protocols are rejected with 400', async () => {
  const root = await mkdtemp(join(tmpdir(), 'retired-protocols-'))
  try {
    const { ctx } = host('standard')
    const handler = createResearchTasks(ctx, { admissionsRoot: root, useGlobalProtocolRegistry: false })
    for (const protocol of ['research-consultation.v1', 'research-opportunity.v1']) {
      const res = await call(handler, request('POST', '/admit', {
        taskId: `retired-${protocol}`,
        sessionId: 'session-1',
        requestId: 'req-1',
        protocol,
        promptText: 'legacy prompt',
      }))
      assert.equal(res.status, 400)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
