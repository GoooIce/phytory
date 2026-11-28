/** Process-local admission and budget for one explicitly bound native agent task. */
const tasks = new WeakMap()
const MAX_TIMER_MS = 2_147_483_647

function positiveInteger(value, name) {
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_TIMER_MS) {
    throw new TypeError(`${name} must be a positive integer at most ${MAX_TIMER_MS}`)
  }
  return value
}

function requireTask(agent, taskId) {
  const task = agent && tasks.get(agent)
  if (!task || task.taskId !== taskId) throw new Error('task identity does not match admitted agent')
  return task
}

function stopTask(task, status) {
  if (task.status !== 'active') return false
  task.stopped = performance.now()
  task.status = status
  clearTimeout(task.timer)
  return true
}

function exhaust(agent, task, reason) {
  if (!stopTask(task, 'exhausted')) return
  task.reason = reason
  agent.cancel({ kind: 'hook', reason: `Agent task ${task.taskId}: ${reason}` })
}

export function beginTask(agent, { taskId, requestId, maxCalls = 12, deadlineMs = 180000 } = {}) {
  if (!agent || typeof agent !== 'object' || typeof agent.cancel !== 'function' || !agent.id) {
    throw new TypeError('a live agent with identity and cancel is required')
  }
  if (typeof taskId !== 'string' || !taskId.trim()) throw new TypeError('taskId is required')
  if (requestId !== undefined && (typeof requestId !== 'string' || !requestId.trim())) throw new TypeError('requestId is invalid')
  if (agent.status === 'running') throw new Error('cannot admit a running agent')
  positiveInteger(maxCalls, 'maxCalls')
  positiveInteger(deadlineMs, 'deadlineMs')
  if (tasks.has(agent)) throw new Error('agent already bound to a task')
  const task = { taskId, requestId, promptSeen: false, maxCalls, deadlineMs, calls: 0, started: performance.now(), status: 'active', reason: null }
  tasks.set(agent, task)
  task.timer = setTimeout(() => exhaust(agent, task, 'deadline exhausted'), deadlineMs)
  task.timer.unref?.()
  return taskStatus(agent, taskId)
}

export function cancelTask(agent, taskId) {
  const task = requireTask(agent, taskId)
  if (stopTask(task, 'cancelled')) {
    task.reason = 'cancelled by user'
    agent.cancel({ kind: 'user' })
  }
  return taskStatus(agent, taskId)
}

export function taskStatus(agent, taskId) {
  const task = requireTask(agent, taskId)
  return {
    taskId: task.taskId, agentId: agent.id, status: task.status, reason: task.reason,
    calls: task.calls, maxCalls: task.maxCalls, deadlineMs: task.deadlineMs,
    elapsedMs: Math.max(0, Math.floor((task.stopped ?? performance.now()) - task.started)),
  }
}

export function finishTask(agent, taskId, outcome = 'finished') {
  const task = requireTask(agent, taskId)
  if (agent.status === 'running') throw new Error('cannot finish a running task')
  if (!['finished', 'partial', 'no_result', 'cancelled'].includes(outcome)) throw new Error('invalid task outcome')
  if (stopTask(task, outcome)) {
    if (outcome === 'cancelled') task.reason = 'cancelled by user'
  }
  return taskStatus(agent, taskId)
}

export function taskCanRun(agent, messages) {
  const task = agent && tasks.get(agent)
  if (!task || task.status !== 'active') return false
  if (performance.now() - task.started >= task.deadlineMs) {
    exhaust(agent, task, 'deadline exhausted')
    return false
  }
  if (messages && task.requestId !== undefined) {
    const userMessages = messages.filter((message) => message?.source?.kind === 'user')
    if (!task.promptSeen && !userMessages.some((message) => message.source.rpcId === task.requestId)) return false
    if (userMessages.some((message) => message.source.rpcId !== task.requestId)) return false
    if (userMessages.length) task.promptSeen = true
  }
  return true
}

export function disposeTask(agent) {
  const task = agent && tasks.get(agent)
  if (!task) return
  stopTask(task, 'disposed')
}

// Called by the agent-scoped monotonic guard, after whitelist enforcement.
export function guardTaskCall(exec) {
  const agent = exec?.agent
  const task = agent && tasks.get(agent)
  if (!task) return 'Agent task not admitted for this agent'
  if (task.status !== 'active') return `Agent task ${task.status}: ${task.reason ?? 'closed'}`
  if (performance.now() - task.started >= task.deadlineMs) {
    exhaust(agent, task, 'deadline exhausted')
    return 'Agent task deadline exhausted'
  }
  if (task.calls >= task.maxCalls) {
    exhaust(agent, task, 'tool-call budget exhausted')
    return 'Agent task tool-call budget exhausted'
  }
  task.calls += 1
  return undefined
}
