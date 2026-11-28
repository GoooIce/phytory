/** Host-local admission for bounded native research tasks with pluggable protocol adapters. */
import { createHash } from 'node:crypto'
import { closeSync, fsyncSync, mkdirSync, openSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { beginTask, cancelTask, disposeTask, finishTask, taskStatus } from '../../packages/workbench-protocols/src/task-control.mjs'
import { getSharedActiveTasksRegistry } from './active-tasks-registry.mjs'
import { admitOpportunity, opportunityStatus } from '../../packages/workbench-protocols/src/research-opportunity.mjs'
import { decodeOpportunityAdmission, OPPORTUNITY_PROTOCOL } from '../../packages/workbench-protocols/src/research-opportunity-schema.mjs'
import { admitConsultation, consultationStatus } from '../../packages/workbench-protocols/src/research-consultation.mjs'
import { decodeConsultationAdmission, decodeConsultationReceipt, CONSULTATION_PROTOCOL } from '../../packages/workbench-protocols/src/research-consultation-schema.mjs'

export const DEFAULT_RESEARCH_TASK_PROTOCOL = '__default__'
const PROTOCOL_REGISTRY_KEY = Symbol.for('phytory.researchTaskProtocols')
const MAX_BODY = 256000
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const BASE_ADMISSION_FIELDS = ['taskId', 'sessionId', 'requestId', 'maxCalls', 'deadlineMs', 'protocol', 'promptText']

class RouteError extends Error {
  constructor(status, message) { super(message); this.status = status }
}
function fail(status, message) { throw new RouteError(status, message) }
function send(res, status, value) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(value))
}
function id(value, name) {
  if (typeof value !== 'string' || !ID.test(value)) fail(400, `invalid ${name}`)
  return value
}
function limit(value, fallback, max, name) {
  if (value === undefined) return fallback
  if (!Number.isSafeInteger(value) || value < 1 || value > max) fail(400, `invalid ${name}`)
  return value
}
function fence(req, trusted) {
  let host
  try { host = new URL(`http://${req.headers.host}`) } catch { fail(403, 'untrusted Host header') }
  if (!trusted.has(host.hostname.toLowerCase()) || host.username || host.password || host.pathname !== '/') fail(403, 'untrusted Host header')
  const origin = req.headers.origin
  if (!origin && req.method !== 'GET') fail(403, 'Origin required')
  if (origin) {
    let parsed
    try { parsed = new URL(origin) } catch { fail(403, 'invalid Origin') }
    const protocol = req.socket?.encrypted ? 'https:' : 'http:'
    if (parsed.protocol !== protocol || parsed.host !== host.host || parsed.origin !== origin) fail(403, 'untrusted Origin')
  }
}
async function bodyOf(req) {
  let size = 0
  const chunks = []
  for await (const chunk of req) {
    const bytes = Buffer.from(chunk)
    size += bytes.length
    if (size > MAX_BODY) fail(413, 'request body too large')
    chunks.push(bytes)
  }
  let body
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { fail(400, 'invalid JSON') }
  if (!body || typeof body !== 'object' || Array.isArray(body)) fail(400, 'JSON object required')
  return body
}
function keys(body, allowed) {
  if (Object.keys(body).some((key) => !allowed.includes(key))) fail(400, 'unknown field')
}
function marker(root, kind, value, data) {
  const dir = join(root, kind)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const file = join(dir, createHash('sha256').update(value).digest('hex') + '.json')
  let fd
  try {
    fd = openSync(file, 'wx', 0o600)
    writeFileSync(fd, JSON.stringify(data))
    fsyncSync(fd)
  } catch (error) {
    if (error.code === 'EEXIST') fail(409, `${kind} already has an admission marker`)
    throw error
  } finally { if (fd !== undefined) closeSync(fd) }
  const dirFd = openSync(dir, 'r')
  try { fsyncSync(dirFd) } finally { closeSync(dirFd) }
}

// The protocol owns validation and closure; the host accepts only its exact
// successful native result, never model prose or an unrelated scientific submit.
function consultationFinished(entry, exec, result) {
  if (exec.name !== 'finish_consultation' || result?.isError !== false
    || !decodeConsultationReceipt(result.value).ok) return false
  const receipt = result.value, binding = receipt.binding, status = consultationStatus(exec.agent)
  if (!status?.closed || status.publicationCallIds.length !== 1 || status.publicationCallIds[0] !== exec.callId
    || binding.taskId !== entry.taskId || binding.sessionId !== entry.sessionId || exec.agent.id !== entry.sessionId
    || binding.requestId !== entry.requestId || binding.publicationCallId !== exec.callId
    || !isDeepStrictEqual(exec.arguments, { result: receipt.result })) return false
  let events
  try { events = exec.agent.session?.snapshotEvents?.() } catch { return false }
  if (!Array.isArray(events)) return false
  const users = events.filter(event => event?.type === 'user/message' && event.data?.source?.kind === 'user')
  const user = users[0], start = events.find(event => event?.type === 'turn/start' && event.seq === binding.turnSeq)
  const content = user?.data?.content
  const text = typeof content === 'string' ? content : Array.isArray(content)
    && content.every(part => part?.type === 'text' && typeof part.text === 'string') ? content.map(part => part.text).join('\n') : null
  return users.length === 1 && user.data.id === binding.userMessageId && user.data.source.rpcId === entry.requestId
    && text === entry.promptText && start?.data?.turn === binding.turn && start.seq < user.seq
}

function getGlobalProtocolRegistry() {
  if (!globalThis[PROTOCOL_REGISTRY_KEY]) {
    globalThis[PROTOCOL_REGISTRY_KEY] = new Map()
  }
  return globalThis[PROTOCOL_REGISTRY_KEY]
}

export function registerResearchTaskProtocol(protocolId, adapter) {
  if (typeof protocolId !== 'string' || !protocolId) {
    throw new TypeError('protocolId must be a non-empty string')
  }
  if (!adapter || typeof adapter !== 'object') {
    throw new TypeError('adapter must be an object')
  }
  const registry = getGlobalProtocolRegistry()
  registry.set(protocolId, adapter)
  return () => {
    if (registry.get(protocolId) === adapter) registry.delete(protocolId)
  }
}

function builtinAdapters() {
  return new Map([
    [CONSULTATION_PROTOCOL, {
      protocol: CONSULTATION_PROTOCOL,
      admissionFields: ['goal'],
      identityFields: ['goal'],
      validateAdmission(body) {
        if (!decodeConsultationAdmission(body).ok) fail(400, 'invalid consultation admission')
        return { protocol: body.protocol, promptText: body.promptText, goal: body.goal }
      },
      expectedPreset() { return 'research-consultation' },
      admit(agent, record) { admitConsultation(agent, record) },
      status(agent) {
        const consultation = consultationStatus(agent)
        return consultation ? { consultation } : null
      },
      onToolResult(entry, exec, result) {
        if (consultationFinished(entry, exec, result)) entry.consultationEnded = true
      },
      onIdle(entry, agent, { finishTask: finish }) {
        const consultation = consultationStatus(agent)
        if (consultation && entry.consultationEnded) {
          finish(agent, entry.taskId)
          return true
        }
        if (consultation?.closed) {
          entry.idleUnknown = true
          return true
        }
        return false
      },
    }],
    [OPPORTUNITY_PROTOCOL, {
      protocol: OPPORTUNITY_PROTOCOL,
      admissionFields: ['goal', 'sourceUrl'],
      identityFields: ['goal', 'sourceUrl'],
      validateAdmission(body) {
        if (!decodeOpportunityAdmission(body).ok) fail(400, 'invalid opportunity admission')
        return { protocol: body.protocol, promptText: body.promptText, goal: body.goal, sourceUrl: body.sourceUrl }
      },
      expectedPreset() { return 'research-opportunity' },
      admit(agent, record) { admitOpportunity(agent, record) },
      status(agent) {
        const opportunity = opportunityStatus(agent)
        return opportunity ? { opportunity } : null
      },
      onToolResult(entry, exec, result) {
        if (exec.name === 'end_research_opportunity' && !result?.isError && result?.value?.ok === true
          && opportunityStatus(exec.agent)?.closed) {
          entry.opportunityEnded = true
        }
      },
      onIdle(entry, agent, { finishTask: finish }) {
        const opportunity = opportunityStatus(agent)
        if (opportunity && entry.opportunityEnded) {
          finish(agent, entry.taskId, opportunity.publicationCallIds.length
            ? opportunity.outcome === 'completed' ? 'finished' : 'partial' : 'no_result')
          return true
        }
        return false
      },
    }],
    [DEFAULT_RESEARCH_TASK_PROTOCOL, {
      protocol: DEFAULT_RESEARCH_TASK_PROTOCOL,
      admissionFields: [],
      identityFields: [],
      validateAdmission(body) {
        if (body.promptText !== undefined) fail(400, 'unknown field')
        return {}
      },
      expectedPreset() { return 'standard' },
      onToolResult() {},
      onIdle() { return false },
    }],
  ])
}

function collectAdapters(ctx, config) {
  const merged = builtinAdapters()
  const addFrom = (source) => {
    if (!source) return
    const entries = source instanceof Map ? source.entries() : Object.entries(source)
    for (const [key, value] of entries) {
      if (value && typeof value === 'object') merged.set(key, value)
    }
  }
  if (config.useGlobalProtocolRegistry !== false) {
    addFrom(getGlobalProtocolRegistry())
  }
  addFrom(ctx?.researchTaskProtocols)
  addFrom(config.protocolAdapters)
  return merged
}

function publicStatus(entry, adapters) {
  const state = taskStatus(entry.agent, entry.taskId)
  if (state.status === 'active' && entry.idleUnknown) state.status = 'unknown'
  const extra = {}
  for (const adapter of adapters.values()) {
    const part = adapter.status?.(entry.agent)
    if (part && typeof part === 'object') Object.assign(extra, part)
  }
  return { ...state, sessionId: entry.sessionId, requestId: entry.requestId, ...extra }
}

export function createResearchTasks(ctx, config = {}) {
  const prefix = (config.mountPrefix ?? '/thoughtdag').replace(/\/+$/, '') + '/api/research-tasks'
  const root = config.admissionsRoot
    ?? process.env.PHYTORY_RESEARCH_TASKS_ROOT
    ?? process.env.GENIEYUMI_RESEARCH_TASKS_ROOT
    ?? join(homedir(), '.phytory', 'research-task-admissions')
  const trusted = new Set(['localhost', '127.0.0.1', '[::1]', ...(config.trustedHosts ?? []).map((host) => String(host).toLowerCase())])
  const entries = new Map()
  const byAgent = new WeakMap()
  const bySession = new WeakMap()
  const resolveAdapters = () => collectAdapters(ctx, config)
  const taskRegistry = config.taskRegistry ?? getSharedActiveTasksRegistry()

  const finishTrackedTask = (agent, taskId, outcome) => {
    finishTask(agent, taskId, outcome)
    const terminal = outcome === 'cancelled' || outcome === 'aborted'
      ? 'aborted'
      : outcome === 'failed'
        ? 'failed'
        : 'completed'
    taskRegistry.finish(taskId, terminal)
  }

  function existingAdmission(record, adapters) {
    const entry = entries.get(record.taskId)
    if (!entry) return undefined
    const fields = new Set(['sessionId', 'requestId', 'maxCalls', 'deadlineMs', 'protocol', 'promptText'])
    for (const adapter of adapters.values()) {
      for (const field of adapter.identityFields ?? []) fields.add(field)
    }
    for (const field of fields) {
      if (entry[field] !== record[field]) fail(409, 'task identity mismatch')
    }
    if (ctx.agents.get(record.sessionId) !== entry.agent) fail(409, 'task identity mismatch')
    return entry
  }

  ctx.on?.('tools/result', (exec, result) => {
    const entry = byAgent.get(exec?.agent)
    if (!entry) return
    const adapters = resolveAdapters()
    const key = entry.protocol ?? DEFAULT_RESEARCH_TASK_PROTOCOL
    const adapter = adapters.get(key)
    adapter?.onToolResult?.(entry, exec, result)
  })
  ctx.on?.('agent/disposed', ({ agent }) => {
    const entry = byAgent.get(agent)
    if (entry) {
      disposeTask(agent)
      taskRegistry.finish(entry.taskId, 'aborted')
    }
  })
  ctx.on?.('session/event', (session, event) => {
    const entry = bySession.get(session)
    if (entry && event.type === 'turn/end' && event.data?.reason?.kind === 'aborted' &&
        event.data.reason.reason?.kind === 'user') entry.userCancelled = true
  })
  ctx.on?.('agent/status', ({ agent, status }) => {
    const entry = byAgent.get(agent)
    if (!entry) return
    if (status === 'running') {
      entry.started = true
      entry.idleUnknown = false
      taskRegistry.setStatus(entry.taskId, 'running')
    }
    if (status !== 'idle' || !entry.started) return
    if (entry.userCancelled) {
      finishTrackedTask(agent, entry.taskId, 'cancelled')
      return
    }
    const adapters = resolveAdapters()
    const key = entry.protocol ?? DEFAULT_RESEARCH_TASK_PROTOCOL
    const adapter = adapters.get(key)
    if (adapter?.onIdle?.(entry, agent, { finishTask: finishTrackedTask })) return
    const questions = ctx.sessionProjections.stateOf(agent.session, 'userQuestions')?.questions
    if (Array.isArray(questions?.active) && questions.active.length === 0) {
      const outcome = adapter?.idleFallbackOutcome?.(agent) ?? 'no_result'
      finishTrackedTask(agent, entry.taskId, outcome)
    } else if (Array.isArray(questions?.active) && questions.active.length > 0) {
      taskRegistry.setStatus(entry.taskId, 'awaiting_approval')
    } else if (!Array.isArray(questions?.active)) {
      entry.idleUnknown = true
    }
  })

  return async function researchTasks(req, res) {
    try {
      fence(req, trusted)
      const url = new URL(req.url, 'http://local')
      if (!url.pathname.startsWith(prefix + '/')) fail(404, 'not found')
      const tail = url.pathname.slice(prefix.length)
      const adapters = resolveAdapters()
      if (req.method === 'POST' && tail === '/admit') {
        const body = await bodyOf(req)
        const protocolKey = body.protocol !== undefined ? body.protocol : DEFAULT_RESEARCH_TASK_PROTOCOL
        const adapter = adapters.get(protocolKey)
        if (!adapter) fail(400, 'unsupported research task protocol')
        const allowedFields = new Set([...BASE_ADMISSION_FIELDS, ...(adapter.admissionFields ?? [])])
        keys(body, [...allowedFields])
        const taskId = id(body.taskId, 'taskId')
        const sessionId = id(body.sessionId, 'sessionId')
        const requestId = id(body.requestId, 'requestId')
        const maxCalls = limit(body.maxCalls, 12, 100, 'maxCalls')
        const deadlineMs = limit(body.deadlineMs, 180000, 900000, 'deadlineMs')

        let extra
        try {
          extra = adapter.validateAdmission ? adapter.validateAdmission(body) : {}
        } catch (error) {
          if (error instanceof RouteError) throw error
          fail(400, error?.message || 'invalid admission')
        }

        const record = { taskId, sessionId, requestId, maxCalls, deadlineMs, ...extra }
        const existing = existingAdmission(record, adapters)
        if (existing) return send(res, 200, publicStatus(existing, adapters))
        if (taskRegistry.isLocked()) {
          fail(423, 'new research tasks are locked during update safe window')
        }
        let agent = ctx.agents.get(sessionId)
        if (!agent) {
          const resolved = await ctx.sessionController.resolveAgent(sessionId)
          agent = resolved?.agent
        }
        const raced = existingAdmission(record, adapters)
        if (raced) return send(res, 200, publicStatus(raced, adapters))
        if (!agent || ctx.agents.get(sessionId) !== agent || agent.id !== sessionId) fail(404, 'live session unavailable')
        if (agent.status !== 'idle') fail(409, 'agent is not idle')
        const expectedPreset = adapter.expectedPreset?.(record)
        if (expectedPreset && ctx.sessionProjections.stateOf(agent.session, 'agentPreset') !== expectedPreset) {
          fail(409, 'wrong agent preset')
        }
        const turn = ctx.sessionProjections.stateOf(agent.session, 'turnBoundary')
        const inbox = ctx.sessionProjections.stateOf(agent.session, 'inbox')
        if (!turn || turn.openTurnStartSeq !== null || turn.lastTurn !== 0 ||
            !Array.isArray(inbox?.['next-step']) || !Array.isArray(inbox?.['next-turn']) ||
            inbox['next-step'].length || inbox['next-turn'].length) fail(409, 'session is not fresh')
        marker(root, 'sessions', sessionId, record)
        marker(root, 'tasks', taskId, record)
        beginTask(agent, record)
        adapter.admit?.(agent, record)
        const entry = { ...record, agent, submitted: false }
        entries.set(taskId, entry)
        byAgent.set(agent, entry)
        bySession.set(agent.session, entry)
        taskRegistry.begin({
          id: taskId,
          kind: 'research_turn',
          label: typeof body.goal === 'string' && body.goal.trim() ? body.goal.trim() : taskId,
        })
        return send(res, 200, publicStatus(entry, adapters))
      }
      const match = /^\/([A-Za-z0-9][A-Za-z0-9._:-]{0,127})(\/cancel)?$/.exec(tail)
      if (!match) fail(404, 'not found')
      const taskId = match[1]
      const entry = entries.get(taskId)
      if (req.method === 'GET' && !match[2]) {
        const sessionId = id(url.searchParams.get('sessionId'), 'sessionId')
        if (!entry) return send(res, 200, { taskId, sessionId, status: 'unknown' })
        if (entry.sessionId !== sessionId) fail(409, 'task identity mismatch')
        if (ctx.agents.get(sessionId) !== entry.agent) return send(res, 200, { taskId, sessionId, status: 'unknown' })
        return send(res, 200, publicStatus(entry, adapters))
      }
      if (req.method === 'POST' && match[2]) {
        const body = await bodyOf(req)
        keys(body, ['sessionId', 'requestId'])
        const sessionId = id(body.sessionId, 'sessionId')
        const requestId = id(body.requestId, 'requestId')
        if (!entry) fail(404, 'task unavailable')
        if (entry.sessionId !== sessionId || entry.requestId !== requestId) fail(409, 'task identity mismatch')
        if (ctx.agents.get(sessionId) !== entry.agent) fail(404, 'task unavailable')
        cancelTask(entry.agent, taskId)
        taskRegistry.finish(taskId, 'aborted')
        return send(res, 200, publicStatus(entry, adapters))
      }
      fail(404, 'not found')
    } catch (error) {
      send(res, error instanceof RouteError ? error.status : 500, { error: error instanceof RouteError ? error.message : 'research task admission failed' })
    }
  }
}

export function registerResearchTasks(ctx, config = {}) {
  const prefix = (config.mountPrefix ?? '/thoughtdag').replace(/\/+$/, '') + '/api/research-tasks'
  const handler = createResearchTasks(ctx, config)
  ctx.effect(() => ctx.webServer.register({ kind: 'prefix', path: prefix, handler }), 'research task admission')
}
