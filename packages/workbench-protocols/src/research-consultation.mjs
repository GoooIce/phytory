/** Native dsh consultation control. No scientific reads, answers, or second agent loop. */
import { isDeepStrictEqual as same } from 'node:util'
import { taskCanRun, taskStatus } from './task-control.mjs'
import { consultationStates as states, CONSULTATION_TOOLS, guardConsultationBudget } from './research-consultation-state.mjs'
import { CONSULTATION_PROTOCOL, CONSULTATION_RESULT_SCHEMA, decodeConsultationAdmission,
  decodeConsultationResult, decodeConsultationReceipt } from './research-consultation-schema.mjs'
export { CONSULTATION_TOOLS, consultationStatus, consultationReady } from './research-consultation-state.mjs'

const fail = message => { throw new Error(`consultation: ${message}`) }
const clone = value => structuredClone(value)
const exact = (value, keys) => value !== null && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))
function stateOf(agent) {
  const state = agent && states.get(agent)
  if (!state) fail('task not admitted')
  if (agent.id !== state.sessionId || agent.session !== state.session) fail('native session identity mismatch')
  return state
}
function contentText(content) {
  return typeof content === 'string' ? content
    : Array.isArray(content) && content.every(part => part?.type === 'text' && typeof part.text === 'string')
      ? content.map(part => part.text).join('\n') : null
}

function nativeTrace(agent, events = agent?.session?.snapshotEvents?.()) {
  const state = stateOf(agent)
  if (!Array.isArray(events) || events.some((event, index) => !Number.isSafeInteger(event?.seq)
    || event.seq < 0 || index > 0 && event.seq <= events[index - 1].seq)) fail('native event order invalid')
  const users = events.filter(event => event.type === 'user/message' && event.data?.source?.kind === 'user')
  if (users.length !== 1 || users[0].data.source.rpcId !== state.requestId
    || contentText(users[0].data.content) !== state.promptText) fail('native request mismatch')
  const user = users[0]
  const start = events.filter(event => event.type === 'turn/start' && event.seq < user.seq).at(-1)
  if (!start || !Number.isSafeInteger(start.data?.turn) || start.data.turn < 1
    || typeof user.data.id !== 'string' || !user.data.id.trim()) fail('native turn unavailable')
  if (events.some(event => event.seq > start.seq && ['turn/start', 'turn/end'].includes(event.type))) fail('native turn already ended or replaced')
  const identity = { userMessageId: user.data.id, userSeq: user.seq, turn: start.data.turn, turnSeq: start.seq }
  if (state.identity && !same(state.identity, identity)) fail('native user or turn identity changed')
  const pairs = new Map()
  for (const event of events) {
    if (event.seq <= start.seq || !['tool/call', 'tool/result'].includes(event.type)) continue
    if (event.seq <= user.seq) fail('native tool predates user request')
    if (event.data?.turn !== undefined && event.data.turn !== identity.turn) fail('native tool turn mismatch')
    if (event.type === 'tool/call') {
      const data = event.data
      if (typeof data?.callId !== 'string' || !data.callId.trim() || pairs.has(data.callId)) fail('duplicate native call')
      let input
      try { input = clone(typeof data.arguments === 'string' ? JSON.parse(data.arguments) : data.arguments) }
      catch { fail('malformed native call') }
      pairs.set(data.callId, { name: data.name, input, callSeq: event.seq })
    } else {
      const message = event.data?.message
      const callId = message?.source?.callId ?? message?.toolCallId
      if (!callId || message.source?.kind !== 'tool' || message.source.callId !== callId
        || message.toolCallId !== callId || typeof message.isError !== 'boolean') fail('native result identity mismatch')
      const pair = pairs.get(callId)
      if (!pair || pair.resultSeq !== undefined) fail('unpaired native result')
      const cited = event.sourceEventSeqs
      if (cited !== undefined && (!Array.isArray(cited) || cited.length !== 1 || cited[0] !== pair.callSeq)) fail('native result call reference mismatch')
      pair.resultSeq = event.seq
      pair.isError = message.isError === true
      // Preserve the actual native content, including structured question errors.
      pair.content = clone(message.content)
    }
  }
  return { ...identity, pairs }
}

function active(exec) {
  const state = stateOf(exec?.agent)
  if (state.closed || state.ending && state.ending !== exec.callId
    || !taskCanRun(exec.agent) || exec.signal?.aborted) fail('task closed, cancelled or ending')
  const budget = taskStatus(exec.agent, state.taskId)
  if (budget.maxCalls !== state.maxCalls || budget.deadlineMs !== state.deadlineMs) fail('task budget identity mismatch')
  if (!CONSULTATION_TOOLS.includes(exec.name)) fail('tool not permitted')
  if (!exec.callId || exec.parent || exec.rootCallId && exec.rootCallId !== exec.callId) fail('root native call required')
  const trace = nativeTrace(exec.agent)
  const pair = trace.pairs.get(exec.callId)
  if (!pair || pair.name !== exec.name || !same(pair.input, exec.arguments) || pair.resultSeq !== undefined) fail('native call identity mismatch')
  if ([...trace.pairs.values()].some(item => item.callSeq < pair.callSeq && item.name === 'finish_consultation'
    && (item.resultSeq === undefined || !item.isError))) fail('terminal call already issued')
  if ([...trace.pairs.values()].some(item => !CONSULTATION_TOOLS.includes(item.name)
    && (item.resultSeq === undefined || !item.isError))) fail('unpermitted native call in turn')
  state.identity ??= { userMessageId: trace.userMessageId, userSeq: trace.userSeq, turn: trace.turn, turnSeq: trace.turnSeq }
  return { state, trace, pair }
}

export function admitConsultation(agent, options) {
  if (!agent || typeof agent !== 'object' || states.has(agent) || agent.id !== options?.sessionId
    || !decodeConsultationAdmission(options).ok || !agent.session) fail('invalid task admission')
  const budget = taskStatus(agent, options.taskId)
  if (!taskCanRun(agent) || budget.maxCalls !== options.maxCalls || budget.deadlineMs !== options.deadlineMs) fail('task budget identity mismatch')
  states.set(agent, { ...clone(options), session: agent.session, ready: false, closed: false,
    ending: null, identity: null, clarification: null, inFlight: new Set(), dispatched: new Set(), receipt: null })
}

export function consultationPromptMatches(agent, messages) {
  const state = states.get(agent)
  if (!state || state.closed || agent.id !== state.sessionId || agent.session !== state.session) return false
  if (!messages) return true
  if (!Array.isArray(messages)) return false
  const users = messages.filter(message => message?.source?.kind === 'user')
  return users.length <= 1 && users.every(message => message.source.rpcId === state.requestId
    && contentText(message.content) === state.promptText)
}

async function checkpoint(ctx, agent) {
  if (typeof ctx.sessions?.flush !== 'function' || typeof ctx.sessionPersistence?.open !== 'function'
    || !await ctx.sessions.flush(agent.session)) fail('durable session unavailable')
  const handle = await ctx.sessionPersistence.open(agent.id, 'read')
  try {
    if (handle.header?.id !== agent.id) fail('durable session identity mismatch')
    return (await handle.read()).events
  } finally { await handle.close() }
}

/** Guard native clarification at dispatch and again after its asynchronous reply. */
export async function beforeConsultationDispatch(exec) {
  const { state, trace } = active(exec)
  if (state.dispatched.has(exec.callId)) fail('duplicate native dispatch')
  if (exec.name === 'ask_user_question') {
    if (state.clarification || [...trace.pairs.values()].filter(item => item.name === 'ask_user_question').length !== 1) fail('one clarification call maximum')
    state.clarification = exec.callId
  }
  state.dispatched.add(exec.callId)
}

export function createConsultationProtocol() {
  function buildTools(ctx) {
    return [{
      name: 'finish_consultation',
      description: 'Finish with an unverified consultation CONTROL record, never scientific evidence. nextSteps are draft suggestions only.',
      parameters: { type: 'object', additionalProperties: false, required: ['result'],
        properties: { result: clone(CONSULTATION_RESULT_SCHEMA) } },
      output: { schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
      async execute(args, exec) {
        const { state, trace, pair } = active(exec)
        if (!exact(args, ['result']) || !decodeConsultationResult(args.result).ok || !same(args, exec.arguments)) fail('invalid result shape')
        if (typeof exec.concludeTurn !== 'function') fail('native turn conclusion unavailable')
        if (state.ending || state.inFlight.size) fail('terminal or clarification call in flight')
        const prior = [...trace.pairs.values()].filter(item => item.callSeq < pair.callSeq)
        if (prior.some(item => item.resultSeq === undefined || item.resultSeq >= pair.callSeq)
          || [...trace.pairs.values()].filter(item => item.name === 'ask_user_question').length > 1) fail('unsettled or repeated clarification')
        // Reserve before the first await: later and parallel dispatches see the fence.
        state.ending = exec.callId
        const result = clone(args.result)
        try {
          const events = await checkpoint(ctx, exec.agent)
          const current = active(exec).trace
          const stored = nativeTrace(exec.agent, events)
          if (!same(current, trace) || !same(stored, trace)) fail('durable native call or turn mismatch')
          const receipt = { ok: true, protocol: CONSULTATION_PROTOCOL, kind: 'research-consultation-receipt.v1',
            binding: { taskId: state.taskId, sessionId: state.sessionId, requestId: state.requestId,
              userMessageId: trace.userMessageId, turn: trace.turn, turnSeq: trace.turnSeq, publicationCallId: exec.callId },
            result, validation: { schema: 'consultation-control-validation.v1', ok: true } }
          if (!decodeConsultationReceipt(receipt).ok) fail('invalid receipt')
          // No await between validation, terminal marking and returning the receipt.
          exec.concludeTurn()
          state.closed = true
          state.receipt = clone(receipt)
          return receipt
        } finally { state.ending = null }
      },
    }]
  }
  function apply(ctx) {
    for (const tool of buildTools(ctx)) ctx.tools.register(tool)
    ctx.effect(() => {
      const mountedAgents = new Set()
      const assembly = ctx.on('system-prompt/assemble', async (_args, _context, next) => {
        const result = await next()
        return { ...result, tools: result.tools.filter(tool => CONSULTATION_TOOLS.includes(tool.name)) }
      }, { prepend: true })
      const ready = ctx.on('agent/pre-step', async ({ agent }, next) => {
        mountedAgents.add(agent)
        const state = states.get(agent)
        if (state) state.ready = !state.disposed && typeof ctx.sessions?.flush === 'function' && typeof ctx.sessionPersistence?.open === 'function'
          && typeof ctx.tools.get?.('ask_user_question', agent)?.execute === 'function'
        return next()
      }, { prepend: true })
      const step = ctx.on('agent/pre-step', async ({ agent, messages }, next) => {
        if (!states.get(agent)?.ready || !taskCanRun(agent, messages) || !consultationPromptMatches(agent, messages)) return { kind: 'reject' }
        const result = await next()
        return taskCanRun(agent) && !states.get(agent)?.closed ? result : { kind: 'reject' }
      })
      const guard = ctx.tools.guard(exec => {
        const state = states.get(exec.agent)
        if (!state?.ready || state.closed || state.ending) return 'Consultation capability unavailable or closed'
        // The shared budget covers native questions, finish attempts and denied names.
        const budget = guardConsultationBudget(exec)
        if (budget) return budget
        try { active(exec); return undefined } catch (error) { return error.message }
      })
      const dispatch = ctx.on('tools/execute', async (exec, next) => {
        await beforeConsultationDispatch(exec)
        const state = stateOf(exec.agent)
        if (exec.name !== 'ask_user_question') return next()
        state.inFlight.add(exec.callId)
        try {
          const result = await next()
          active(exec)
          return result
        } finally { state.inFlight.delete(exec.callId) }
      }, { prepend: true })
      const disposed = ctx.on('agent/disposed', ({ agent }) => {
        const state = states.get(agent)
        if (state) { state.ready = false; state.disposed = true }
        mountedAgents.delete(agent)
      })
      return () => {
        assembly(); ready(); step(); guard(); dispatch(); disposed()
        // Disposal of this capability must fail closed for its admitted agents.
        // Per-agent disposal also covers inherited/global mounting.
        for (const agent of mountedAgents) {
          const state = states.get(agent)
          if (state) state.ready = false
        }
        mountedAgents.clear()
      }
    })
  }
  return { buildTools, apply }
}

export const name = 'research-consultation'
export const inject = ['tools', 'sessions', 'sessionPersistence']
export function apply(ctx) { return createConsultationProtocol().apply(ctx) }
