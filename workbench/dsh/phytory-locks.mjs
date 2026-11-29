/**
 * Re-entry execution lease management under `.phytory/runtime/locks/<workItemId>.lock`.
 *
 * Strictly separated from persistent semantic claims (`claimed_by` in Markdown Frontmatter):
 * - Runtime locks live exclusively under `.phytory/runtime/locks/` (gitignored).
 * - Crash / restart / heartbeat-timeout recovery reclaims expired locks only after confirming
 *   the previous session has exited, and marks the work item recoverable without mutating truth files.
 */
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { WORK_ITEM_ID_RE } from '../../packages/workbench-protocols/src/phytory-work-contract.mjs'
import { HostRouteError } from './host-utils.mjs'
import { assertSafeWorkspacePath, atomicWriteText, withSerialLock } from './phytory-store.mjs'

const DEFAULT_TTL_MS = 60_000
const RECOVERABLE_FILE = '_recoverable.json'

function validateWorkItemId(workItemId) {
  if (typeof workItemId !== 'string' || !WORK_ITEM_ID_RE.test(workItemId.trim())) {
    throw new HostRouteError(400, '无效的工作项 ID')
  }
  return workItemId.trim()
}

async function readRecoverableMap(workspaceReal) {
  const filePath = join(workspaceReal, '.phytory', 'runtime', 'locks', RECOVERABLE_FILE)
  if (!existsSync(filePath)) return {}
  try {
    const parsed = JSON.parse(await readFile(filePath, 'utf8'))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

async function writeRecoverableMap(workspaceReal, map) {
  await atomicWriteText(
    workspaceReal,
    ['.phytory', 'runtime', 'locks', RECOVERABLE_FILE],
    JSON.stringify(map, null, 2) + '\n',
  )
}

export async function listExecutionLeases(workspaceRoot) {
  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot)
  const locksDir = join(workspaceReal, '.phytory', 'runtime', 'locks')
  const activeLeases = {}
  if (existsSync(locksDir)) {
    const entries = await readdir(locksDir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.lock')) continue
      try {
        const parsed = JSON.parse(await readFile(join(locksDir, entry.name), 'utf8'))
        if (parsed && typeof parsed.workItemId === 'string' && WORK_ITEM_ID_RE.test(parsed.workItemId)) {
          activeLeases[parsed.workItemId] = parsed
        }
      } catch {
        // Ignore unreadable lock fragments; reclaim will clean them up.
      }
    }
  }
  const recoverableMap = await readRecoverableMap(workspaceReal)
  const recoverableIds = Object.keys(recoverableMap).sort()
  return { activeLeases, recoverableIds, recoverableMap }
}

export async function acquireExecutionLease(workspaceRoot, input, { hostInstanceId = 'host-default', now = () => Date.now() } = {}) {
  const workItemId = validateWorkItemId(input?.workItemId)
  const sessionId = typeof input?.sessionId === 'string' && input.sessionId.trim() ? input.sessionId.trim() : null
  const runId = typeof input?.runId === 'string' && input.runId.trim() ? input.runId.trim() : null
  if (!sessionId || !runId) {
    throw new HostRouteError(400, '获取执行租约需要提供 sessionId 和 runId')
  }
  const ttlMs = Number.isFinite(input?.ttlMs) && Number(input.ttlMs) > 0 ? Math.floor(Number(input.ttlMs)) : DEFAULT_TTL_MS
  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot)

  return withSerialLock(`lease:${workspaceReal}:${workItemId}`, async () => {
    const locksDir = join(workspaceReal, '.phytory', 'runtime', 'locks')
    await mkdir(locksDir, { recursive: true, mode: 0o755 })
    const lockFile = join(locksDir, `${workItemId}.lock`)
    if (existsSync(lockFile)) {
      const existing = JSON.parse(await readFile(lockFile, 'utf8').catch(() => 'null'))
      if (existing && existing.runId !== runId) {
        const err = new HostRouteError(409, `工作项 ${workItemId} 已有活跃执行租约（runId: ${existing.runId}）`)
        err.code = 'LEASE_HELD'
        throw err
      }
    }
    const isoNow = new Date(now()).toISOString()
    const lease = {
      workItemId,
      sessionId,
      runId,
      pid: typeof input?.pid === 'number' && Number.isFinite(input.pid) ? input.pid : process.pid,
      hostInstanceId,
      acquiredAt: isoNow,
      heartbeatAt: isoNow,
      ttlMs,
    }
    await atomicWriteText(
      workspaceReal,
      ['.phytory', 'runtime', 'locks', `${workItemId}.lock`],
      JSON.stringify(lease, null, 2) + '\n',
    )
    const recoverableMap = await readRecoverableMap(workspaceReal)
    if (Object.hasOwn(recoverableMap, workItemId)) {
      delete recoverableMap[workItemId]
      await writeRecoverableMap(workspaceReal, recoverableMap)
    }
    return lease
  })
}

export async function heartbeatExecutionLease(workspaceRoot, input, { now = () => Date.now() } = {}) {
  const workItemId = validateWorkItemId(input?.workItemId)
  const runId = typeof input?.runId === 'string' && input.runId.trim() ? input.runId.trim() : null
  if (!runId) throw new HostRouteError(400, '续期执行租约需要提供 runId')
  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot)

  return withSerialLock(`lease:${workspaceReal}:${workItemId}`, async () => {
    const lockFile = join(workspaceReal, '.phytory', 'runtime', 'locks', `${workItemId}.lock`)
    if (!existsSync(lockFile)) {
      throw new HostRouteError(404, `未找到工作项 ${workItemId} 的执行租约`)
    }
    const existing = JSON.parse(await readFile(lockFile, 'utf8'))
    if (existing.runId !== runId) {
      throw new HostRouteError(409, '执行租约归属不匹配，拒绝续期')
    }
    const updated = {
      ...existing,
      heartbeatAt: new Date(now()).toISOString(),
    }
    await atomicWriteText(
      workspaceReal,
      ['.phytory', 'runtime', 'locks', `${workItemId}.lock`],
      JSON.stringify(updated, null, 2) + '\n',
    )
    return updated
  })
}

export async function releaseExecutionLease(workspaceRoot, input) {
  const workItemId = validateWorkItemId(input?.workItemId)
  const runId = typeof input?.runId === 'string' && input.runId.trim() ? input.runId.trim() : null
  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot)

  return withSerialLock(`lease:${workspaceReal}:${workItemId}`, async () => {
    const lockFile = join(workspaceReal, '.phytory', 'runtime', 'locks', `${workItemId}.lock`)
    if (!existsSync(lockFile)) return { released: false, workItemId }
    if (runId) {
      const existing = JSON.parse(await readFile(lockFile, 'utf8').catch(() => 'null'))
      if (existing && existing.runId && existing.runId !== runId) {
        throw new HostRouteError(409, '执行租约归属不匹配，拒绝释放')
      }
    }
    await unlink(lockFile).catch(() => {})
    return { released: true, workItemId }
  })
}

/**
 * Reclaim expired execution leases when either:
 *   1. Host restarted (`lease.hostInstanceId !== currentHostInstanceId`) AND old session is confirmed exited, OR
 *   2. Heartbeat timed out (`now - heartbeatAt > lease.ttlMs`) AND old session is confirmed exited.
 *
 * Marks reclaimed items in runtime `_recoverable.json` without mutating Markdown truth files.
 */
export async function reclaimExpiredLeases(
  workspaceRoot,
  {
    hostInstanceId = 'host-default',
    now = () => Date.now(),
    isSessionAlive = () => false,
  } = {},
) {
  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot)
  const locksDir = join(workspaceReal, '.phytory', 'runtime', 'locks')
  if (!existsSync(locksDir)) {
    return { reclaimedIds: [], activeLeases: {}, recoverableIds: [] }
  }

  return withSerialLock(`lease-reclaim:${workspaceReal}`, async () => {
    const entries = await readdir(locksDir, { withFileTypes: true }).catch(() => [])
    const nowMs = now()
    const reclaimedIds = []
    const recoverableMap = await readRecoverableMap(workspaceReal)
    let recoverableDirty = false

    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.lock')) continue
      const fullPath = join(locksDir, entry.name)
      let lease
      try {
        lease = JSON.parse(await readFile(fullPath, 'utf8'))
      } catch {
        await unlink(fullPath).catch(() => {})
        continue
      }
      if (!lease || typeof lease.workItemId !== 'string') {
        await unlink(fullPath).catch(() => {})
        continue
      }

      const heartbeatMs = Date.parse(lease.heartbeatAt ?? lease.acquiredAt ?? 0)
      const ttlMs = Number.isFinite(lease.ttlMs) && lease.ttlMs > 0 ? lease.ttlMs : DEFAULT_TTL_MS
      const hostRestarted = lease.hostInstanceId !== hostInstanceId
      const heartbeatTimedOut = !Number.isFinite(heartbeatMs) || (nowMs - heartbeatMs) > ttlMs

      if (!hostRestarted && !heartbeatTimedOut) continue

      const alive = await Promise.resolve(isSessionAlive(lease)).catch(() => false)
      if (alive) continue

      await unlink(fullPath).catch(() => {})
      reclaimedIds.push(lease.workItemId)
      recoverableMap[lease.workItemId] = {
        workItemId: lease.workItemId,
        recoveredFromRunId: lease.runId ?? null,
        recoveredFromSessionId: lease.sessionId ?? null,
        reason: hostRestarted ? 'host_restarted' : 'heartbeat_timeout',
        recoveredAt: new Date(nowMs).toISOString(),
      }
      recoverableDirty = true
    }

    if (recoverableDirty) {
      await writeRecoverableMap(workspaceReal, recoverableMap)
    }

    reclaimedIds.sort()
    const state = await listExecutionLeases(workspaceReal)
    return {
      reclaimedIds,
      activeLeases: state.activeLeases,
      recoverableIds: state.recoverableIds,
    }
  })
}
