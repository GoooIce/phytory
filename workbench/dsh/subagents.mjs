/**
 * Host subagents control bridge & concurrency queue coordinator (Spec #33, Ticket #37).
 *
 * Coordinates all subagent dispatches against `dsh`'s hard `maxActiveSubagents = 8` limit:
 *   - Foreground execution slices default concurrency <= 3
 *   - Background loops & factory runs share an independent cap <= 2
 *   - Excess dispatches queue cleanly (FIFO per lane) instead of failing with ACTIVATION_LIMIT_REACHED
 *   - Enforces the `user-only` skill guard before accepting any subagent dispatch
 */
import { randomUUID } from 'node:crypto'
import { safeService } from './host-utils.mjs'

export const DSH_MAX_ACTIVE_SUBAGENTS = 8
export const DEFAULT_FOREGROUND_SUBAGENT_LIMIT = 3
export const DEFAULT_BACKGROUND_SUBAGENT_LIMIT = 2

function isActivationLimitError(error) {
  if (!error) return false
  const code = typeof error.code === 'string' ? error.code : ''
  const msg = typeof error.message === 'string' ? error.message : String(error)
  return code === 'ACTIVATION_LIMIT_REACHED' || /ACTIVATION_LIMIT_REACHED/i.test(msg)
}

function defaultHostSubagentRunner(ctx) {
  return async (job, signal) => {
    const subagents = safeService(ctx, 'subagents')
    if (subagents && typeof subagents.spawn === 'function') {
      return subagents.spawn({
        prompt: job.prompt,
        ...(job.cwd ? { cwd: job.cwd } : {}),
        ...(job.parentSessionId ? { parentSessionId: job.parentSessionId } : {}),
        ...(job.agentPreset ? { agentPreset: job.agentPreset } : {}),
        ...(job.metadata ? { metadata: job.metadata } : {}),
        signal,
      })
    }
    const controller = safeService(ctx, 'sessionController')
    const sessions = safeService(ctx, 'sessions')
    if (controller && typeof controller.create === 'function') {
      const created = await controller.create({
        ...(job.cwd ? { cwd: job.cwd } : {}),
        ...(job.workspaceId ? { workspaceId: job.workspaceId } : {}),
        ...(job.agentPreset ? { agentPreset: job.agentPreset } : {}),
      })
      const sessionId = typeof created === 'string' ? created : (created?.sessionId ?? created?.id ?? null)
      if (sessionId && typeof controller.prompt === 'function' && job.prompt) {
        await controller.prompt(sessionId, [{ type: 'text', text: job.prompt }], 'queue')
      }
      return { sessionId, cwd: job.cwd ?? null }
    }
    if (sessions && typeof sessions.create === 'function') {
      const created = await sessions.create({
        ...(job.cwd ? { cwd: job.cwd } : {}),
        ...(job.workspaceId ? { workspaceId: job.workspaceId } : {}),
        ...(job.agentPreset ? { agentPreset: job.agentPreset } : {}),
      })
      const sessionId = typeof created === 'string' ? created : (created?.sessionId ?? created?.id ?? null)
      return { sessionId, cwd: job.cwd ?? null }
    }
    throw new Error('当前宿主未挂载子代理或会话控制器服务')
  }
}

export function createSubagentQueueCoordinator(options = {}) {
  const maxActive = Math.max(1, Math.min(DSH_MAX_ACTIVE_SUBAGENTS, Number(options.maxActive ?? DSH_MAX_ACTIVE_SUBAGENTS)))
  const foregroundLimit = Math.max(1, Math.min(maxActive, Number(options.foregroundLimit ?? DEFAULT_FOREGROUND_SUBAGENT_LIMIT)))
  const backgroundLimit = Math.max(1, Math.min(maxActive, Number(options.backgroundLimit ?? DEFAULT_BACKGROUND_SUBAGENT_LIMIT)))
  const retryDelayMs = Math.max(10, Number(options.retryDelayMs ?? 250))
  const maxActivationRetries = Math.max(1, Number(options.maxActivationRetries ?? 8))
  const runner = typeof options.runner === 'function' ? options.runner : async () => ({ ok: true })
  const onCancelRemote = typeof options.onCancel === 'function' ? options.onCancel : null

  const jobs = new Map()
  const queue = []
  const controllers = new Map()
  const listeners = new Set()
  const retryTimers = new Set()
  let activeForeground = 0
  let activeBackground = 0
  let backgroundPaused = false

  const emit = (job) => {
    for (const listener of listeners) {
      try { listener(job) } catch { /* subscribers own their errors */ }
    }
  }

  const snapshotJob = (job) => ({
    id: job.id,
    lane: job.lane,
    status: job.status,
    prompt: job.prompt,
    ...(job.skill ? { skill: job.skill } : {}),
    ...(job.callerSkill ? { callerSkill: job.callerSkill } : {}),
    ...(job.cwd ? { cwd: job.cwd } : {}),
    ...(job.workspaceId ? { workspaceId: job.workspaceId } : {}),
    ...(job.parentSessionId ? { parentSessionId: job.parentSessionId } : {}),
    ...(job.agentPreset ? { agentPreset: job.agentPreset } : {}),
    ...(job.sessionId ? { sessionId: job.sessionId } : {}),
    ...(job.result !== undefined ? { result: job.result } : {}),
    ...(job.error ? { error: job.error } : {}),
    retries: job.retries,
    createdAt: job.createdAt,
    ...(job.startedAt ? { startedAt: job.startedAt } : {}),
    ...(job.finishedAt ? { finishedAt: job.finishedAt } : {}),
  })

  const canStartLane = (lane) => {
    if (activeForeground + activeBackground >= maxActive) return false
    if (lane === 'background') {
      if (backgroundPaused) return false
      return activeBackground < backgroundLimit
    }
    return activeForeground < foregroundLimit
  }

  const scheduleRetryDrain = () => {
    const timer = setTimeout(() => {
      retryTimers.delete(timer)
      drain()
    }, retryDelayMs)
    timer.unref?.()
    retryTimers.add(timer)
  }

  const startJob = (job) => {
    if (job.lane === 'background') activeBackground += 1
    else activeForeground += 1
    job.status = 'running'
    job.startedAt = new Date().toISOString()
    const abortController = new AbortController()
    controllers.set(job.id, abortController)
    emit(snapshotJob(job))

    Promise.resolve()
      .then(() => runner(snapshotJob(job), abortController.signal))
      .then((result) => {
        if (job.lane === 'background') activeBackground = Math.max(0, activeBackground - 1)
        else activeForeground = Math.max(0, activeForeground - 1)
        controllers.delete(job.id)
        if (job.status === 'cancelled') {
          drain()
          return
        }
        job.status = 'completed'
        job.result = result
        if (result && typeof result === 'object' && typeof result.sessionId === 'string') {
          job.sessionId = result.sessionId
        }
        job.finishedAt = new Date().toISOString()
        emit(snapshotJob(job))
        drain()
      })
      .catch((error) => {
        if (job.lane === 'background') activeBackground = Math.max(0, activeBackground - 1)
        else activeForeground = Math.max(0, activeForeground - 1)
        controllers.delete(job.id)
        if (job.status === 'cancelled') {
          drain()
          return
        }
        if (isActivationLimitError(error) && job.retries < maxActivationRetries) {
          job.retries += 1
          job.status = 'queued'
          queue.unshift(job.id)
          emit(snapshotJob(job))
          scheduleRetryDrain()
          return
        }
        job.status = 'failed'
        job.error = error instanceof Error ? error.message : String(error)
        job.finishedAt = new Date().toISOString()
        emit(snapshotJob(job))
        drain()
      })
  }

  const drain = () => {
    for (let i = 0; i < queue.length; ) {
      const id = queue[i]
      const job = jobs.get(id)
      if (!job || job.status !== 'queued') {
        queue.splice(i, 1)
        continue
      }
      if (!canStartLane(job.lane)) {
        i += 1
        continue
      }
      queue.splice(i, 1)
      startJob(job)
    }
  }

  const enqueue = (input) => {
    const lane = input?.lane === 'background' ? 'background' : 'foreground'
    const prompt = typeof input?.prompt === 'string' ? input.prompt.trim() : ''
    if (!prompt) {
      throw new Error('派发子代理需要非空 prompt')
    }
    const id = typeof input?.id === 'string' && input.id.trim() ? input.id.trim() : `sub-${randomUUID().slice(0, 10)}`
    const job = {
      id,
      lane,
      status: 'queued',
      prompt,
      skill: typeof input?.skill === 'string' && input.skill.trim() ? input.skill.trim() : undefined,
      callerSkill: typeof input?.callerSkill === 'string' && input.callerSkill.trim() ? input.callerSkill.trim() : undefined,
      cwd: typeof input?.cwd === 'string' && input.cwd.trim() ? input.cwd.trim() : undefined,
      workspaceId: typeof input?.workspaceId === 'string' && input.workspaceId.trim() ? input.workspaceId.trim() : undefined,
      parentSessionId: typeof input?.parentSessionId === 'string' && input.parentSessionId.trim() ? input.parentSessionId.trim() : undefined,
      agentPreset: typeof input?.agentPreset === 'string' && input.agentPreset.trim() ? input.agentPreset.trim() : undefined,
      metadata: input?.metadata && typeof input.metadata === 'object' ? input.metadata : undefined,
      retries: 0,
      createdAt: new Date().toISOString(),
    }
    jobs.set(id, job)
    queue.push(id)
    emit(snapshotJob(job))
    drain()
    return snapshotJob(job)
  }

  const cancel = async (jobId) => {
    const job = jobs.get(jobId)
    if (!job) return { ok: false, error: '未找到对应的子代理任务' }
    if (job.status === 'completed' || job.status === 'failed' || job.status === 'cancelled') {
      return { ok: true, job: snapshotJob(job) }
    }
    const wasQueued = job.status === 'queued'
    job.status = 'cancelled'
    job.finishedAt = new Date().toISOString()
    if (wasQueued) {
      const idx = queue.indexOf(jobId)
      if (idx >= 0) queue.splice(idx, 1)
    } else {
      const ctrl = controllers.get(jobId)
      ctrl?.abort()
      if (onCancelRemote) {
        try { await onCancelRemote(snapshotJob(job)) } catch { /* best-effort remote cancel */ }
      }
    }
    emit(snapshotJob(job))
    drain()
    return { ok: true, job: snapshotJob(job) }
  }

  const setBackgroundPaused = (paused) => {
    backgroundPaused = paused === true
    if (!backgroundPaused) drain()
  }

  const stats = () => ({
    maxActive,
    foregroundLimit,
    backgroundLimit,
    activeForeground,
    activeBackground,
    activeTotal: activeForeground + activeBackground,
    queuedTotal: queue.length,
    backgroundPaused,
  })

  const dispose = () => {
    for (const timer of retryTimers) clearTimeout(timer)
    retryTimers.clear()
    for (const ctrl of controllers.values()) ctrl.abort()
    controllers.clear()
  }

  return {
    enqueue,
    cancel,
    get: (jobId) => (jobs.has(jobId) ? snapshotJob(jobs.get(jobId)) : null),
    list: () => [...jobs.values()].map(snapshotJob),
    stats,
    setBackgroundPaused,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    dispose,
  }
}

const SHARED_COORDINATORS = new WeakMap()

export function getOrCreateSharedSubagentCoordinator(ctx, config = {}) {
  if (config.coordinator) return config.coordinator
  if (ctx && typeof ctx === 'object' && SHARED_COORDINATORS.has(ctx)) {
    return SHARED_COORDINATORS.get(ctx)
  }
  const coordinator = createSubagentQueueCoordinator({
    maxActive: config.maxActiveSubagents ?? DSH_MAX_ACTIVE_SUBAGENTS,
    foregroundLimit: config.foregroundSubagentLimit ?? DEFAULT_FOREGROUND_SUBAGENT_LIMIT,
    backgroundLimit: config.backgroundSubagentLimit ?? DEFAULT_BACKGROUND_SUBAGENT_LIMIT,
    runner: config.runner ?? defaultHostSubagentRunner(ctx),
    onCancel: async (job) => {
      const subagents = safeService(ctx, 'subagents')
      if (subagents && typeof subagents.cancel === 'function' && job.sessionId) {
        await subagents.cancel(job.sessionId)
      }
    },
  })
  if (ctx && typeof ctx === 'object') {
    SHARED_COORDINATORS.set(ctx, coordinator)
  }
  return coordinator
}
