/** Agent-scoped native display control; never a scientific tool or an independent driver. */
import { isDeepStrictEqual as same } from 'node:util'

const fail = reason => { throw new Error(`canvas-view: ${reason}`) }
const identity = value => typeof value === 'string' && value.trim().length > 0

export function buildNativeCanvasTool({ name, description, parameters, read, protocol, key, extra = () => ({}) }) {
  const dispatched = new WeakMap()
  return {
    name, description, parameters,
    output: { schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    async execute(args, exec) {
      const declaration = read(args)
      if (!declaration || !same(args, exec?.arguments)) fail('invalid declaration or call arguments')
      const agent = exec?.agent
      if (!identity(agent?.id) || !agent.session || exec.name !== name || exec.signal?.aborted || exec.parent
        || !identity(exec.callId) || exec.rootCallId && exec.rootCallId !== exec.callId) fail('root native call required')
      const events = agent.session.snapshotEvents?.()
      if (!Array.isArray(events) || events.some((event, index) => !Number.isSafeInteger(event?.seq)
        || event.seq < 0 || index > 0 && event.seq <= events[index - 1].seq)) fail('native event order invalid')
      const start = events.filter(event => event.type === 'turn/start').at(-1)
      if (!start || !Number.isSafeInteger(start.data?.turn) || start.data.turn < 1
        || events.some(event => event.seq > start.seq && event.type === 'turn/end')) fail('active native turn required')
      const users = events.filter(event => event.seq > start.seq && event.type === 'user/message' && event.data?.source?.kind === 'user')
      if (users.length !== 1 || !identity(users[0].data.id) || !identity(users[0].data.source.rpcId)) fail('exact native user request required')
      const user = users[0]
      for (const terminal of events.filter(event => event.seq > start.seq && event.type === 'tool/call'
        && ['submit_answer', 'end_research'].includes(event.data?.name))) {
        const result = events.find(event => event.type === 'tool/result'
          && event.data?.message?.source?.callId === terminal.data.callId)?.data.message
        let value
        try {
          const content = result?.content
          value = JSON.parse(typeof content === 'string' ? content : content.map(part => part.text).join('\n'))
        } catch { /* A pending or unreadable terminal result closes display admission. */ }
        if (result?.isError !== true && value?.ok !== false) fail('terminal call pending or closed')
      }
      const calls = events.filter(event => event.type === 'tool/call' && event.data?.callId === exec.callId)
      const call = calls[0]
      if (calls.length !== 1 || call.seq <= user.seq || call.data.name !== name
        || call.data.turn !== undefined && call.data.turn !== start.data.turn) fail('native call identity mismatch')
      let input
      try { input = typeof call.data.arguments === 'string' ? JSON.parse(call.data.arguments) : call.data.arguments }
      catch { fail('malformed native call arguments') }
      if (!same(input, args) || events.some(event => event.type === 'tool/result'
        && (event.data?.message?.source?.callId === exec.callId || event.data?.message?.toolCallId === exec.callId))) fail('native call arguments mismatch or call already completed')
      let seen = dispatched.get(agent)
      if (!seen) { seen = new Set(); dispatched.set(agent, seen) }
      if (seen.has(exec.callId)) fail('duplicate native dispatch')
      seen.add(exec.callId)
      const binding = { session_id: agent.id,
        request_id: user.data.source.rpcId, user_message_id: user.data.id, turn: start.data.turn,
        turn_seq: start.seq, call_id: exec.callId, call_seq: call.seq }
      return { ok: true, protocol, ...binding, [key]: structuredClone(declaration), ...extra(declaration, binding, events) }
    },
  }
}
