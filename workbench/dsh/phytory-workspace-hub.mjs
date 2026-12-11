/**
 * Shared deep `.phytory/` Workspace Truth Hub & order-independent dual-transport
 * route dispatcher for all Phytory methodology skill modules under `workbench/dsh/`.
 *
 * Responsibilities:
 * 1. Single per-plugin-instance truth coordinator owning per-workspace monotonic
 *    `revision` counters, serialized SQLite index rebuilds (`.phytory/runtime/index.sqlite`),
 *    recursive `.phytory/` file watchers, active SSE subscriber sets (Node + Fetch),
 *    and execution lease configuration (`hostInstanceId`, `now`, `isSessionAlive`).
 * 2. Consistent workspace resolution across HTTP routes (explicit `workspaceId`) and
 *    `dsh` tools (explicit `workspaceId`, `workspacePath`, or `cwd` reverse-matched
 *    against `workspaceRegistry` realpaths so every tool mutation updates the exact
 *    registered workspace's monotonic revision, SQLite index, and SSE subscribers).
 * 3. Self-triggered `fs.watch` tick deduplication via deterministic snapshot fingerprinting
 *    so host-initiated mutations push SSE immediately without racing debounce timers or
 *    emitting spurious duplicate snapshots, while external disk edits still propagate live.
 * 4. Order-independent dual-transport mounting (`ctx.webServer` + `ctx.connection.fetch`,
 *    with legacy `ctx.server.route` fallback ONLY on minimal mock hosts lacking both):
 *    all `/api/phytory` and `/api/phytory/<subpath>` modules share one unified prefix
 *    dispatcher using exact-first + longest-prefix matching, eliminating prefix-shadowing
 *    regardless of registration order in `workbench/dsh/index.mjs`.
 *
 * Strictly isolated from append-only human & hypothesis ledgers (ADR-0002).
 */
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, realpathSync } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import {
  HostRouteError,
  createDualTransportHandlers,
  fence,
  formatHostRouteErrorBody,
  mountDualTransportRoutes,
  normalizeMountPrefix,
  resolveWorkspace,
  safeService,
  sendJson,
  trustedHostSet,
  validateWorkspaceId,
} from './host-utils.mjs'
import {
  deriveSnapshotFromTruth,
  persistPhytorySnapshotIndex,
  readPersistedIndexRevision,
} from './phytory-index.mjs'
import {
  acquireExecutionLease,
  heartbeatExecutionLease,
  listExecutionLeases,
  reclaimExpiredLeases,
  releaseExecutionLease,
} from './phytory-locks.mjs'
import { scanPhytoryTruth, withSerialLock } from './phytory-store.mjs'
import { createPhytoryRecursiveWatcher } from './phytory-watcher.mjs'

const HUBS_BY_CTX = new WeakMap()
const SSE_KEEPALIVE_MS = 25_000
const PHYTORY_ROOT_API_PATH = '/api/phytory'

function tryRealpathSync(rawPath) {
  if (typeof rawPath !== 'string' || !rawPath.trim()) return null
  const trimmed = rawPath.trim()
  try {
    return realpathSync(trimmed)
  } catch {
    return resolve(trimmed)
  }
}

function normalizeNamespaceBasePath(basePath) {
  if (typeof basePath !== 'string') return ''
  const trimmed = basePath.trim()
  if (!trimmed || trimmed === '/') return ''
  const withLeading = trimmed.startsWith('/') ? trimmed : `/${trimmed}`
  return withLeading.replace(/\/+$/, '')
}

function isPhytoryFamilyBasePath(cleanBasePath) {
  return cleanBasePath === PHYTORY_ROOT_API_PATH || cleanBasePath.startsWith(`${PHYTORY_ROOT_API_PATH}/`)
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0
}

/**
 * Deterministic SHA-256 fingerprint of all observable truth, wiki, artifact,
 * out-of-scope, parse-error, and execution-lease fields (excluding `revision`).
 * Used to deduplicate self-triggered `fs.watch` debounce ticks while ensuring
 * every genuine external edit triggers a new revision and SSE broadcast.
 */
export function computePhytorySnapshotFingerprint(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return 'empty'
  const parts = [
    `init:${snapshot.initialized ? 1 : 0}`,
    `git:${snapshot.isGitRepo ? 1 : 0}:${snapshot.gitHead ?? ''}`,
    `docs:${snapshot.hasGlossary ? 1 : 0}:${snapshot.hasAdrDir ? 1 : 0}`,
  ]

  const workItems = [...(snapshot.workItems ?? [])]
    .map(w => `wi:${w.id}|${w.relativePath}|${w.etag}|${w.state}`)
    .sort()
  const wikiPages = [...(snapshot.wikiPages ?? [])]
    .map(p => `wk:${p.slug}|${p.relativePath}|${p.etag}|${p.derivedStale ? 1 : 0}|${(p.staleReasons ?? []).join(',')}`)
    .sort()
  const artifacts = [...(snapshot.artifacts ?? [])]
    .map(a => `ar:${a.id}|${a.category}|${a.packId ?? ''}|${a.relativePath}|${a.mtimeMs ?? 0}|${a.title}|${(a.workItemIds ?? []).join(',')}`)
    .sort()
  const outOfScope = [...(snapshot.outOfScope ?? [])]
    .map(o => `oo:${o.slug}|${o.category ?? ''}|${o.relativePath}|${o.mtimeMs ?? 0}|${o.title}`)
    .sort()
  const parseErrors = [...(snapshot.parseErrors ?? [])]
    .map(e => `pe:${e.relativePath}|${e.line}|${e.message}|${e.rawPreview}`)
    .sort()
  const leases = Object.entries(snapshot.activeLeases ?? {})
    .map(([id, lease]) => `ls:${id}|${lease?.runId ?? ''}|${lease?.sessionId ?? ''}|${lease?.heartbeatAt ?? ''}`)
    .sort()
  const recoverable = [...(snapshot.recoverableIds ?? [])]
    .map(id => `rc:${id}`)
    .sort()

  const payload = [
    ...parts,
    ...workItems,
    ...wikiPages,
    ...artifacts,
    ...outOfScope,
    ...parseErrors,
    ...leases,
    ...recoverable,
  ].join('\n')

  return createHash('sha256').update(payload).digest('hex')
}

function createSseEventPayload(snapshot) {
  return `data: ${JSON.stringify({ type: 'snapshot', snapshot })}\n\n`
}

/**
 * Create an instance-scoped `.phytory/` Workspace Truth Hub bound to `ctx`.
 */
export function createPhytoryWorkspaceHub(ctx, config = {}) {
  let hostInstanceId = config.hostInstanceId ?? `host-${process.pid}-${randomUUID().slice(0, 8)}`
  let watcherDebounceMs = typeof config.watcherDebounceMs === 'number' ? config.watcherDebounceMs : 80
  let nowFn = typeof config.now === 'function' ? config.now : () => Date.now()
  let trustedHosts = Array.isArray(config.trustedHosts) ? [...config.trustedHosts] : []

  const defaultIsSessionAlive = (lease) => {
    const sessions = safeService(ctx, 'sessions')
    if (!sessions || !lease?.sessionId) return false
    if (typeof sessions.get === 'function') {
      const live = sessions.get(lease.sessionId)
      if (live) return true
    }
    if (typeof sessions.list === 'function') {
      const listed = sessions.list()
      if (Array.isArray(listed) && listed.some(s => s && s.id === lease.sessionId)) return true
    }
    return false
  }

  let isSessionAliveFn = typeof config.isSessionAlive === 'function'
    ? config.isSessionAlive
    : defaultIsSessionAlive

  // Per-workspace truth/revision/SSE/watcher state keyed by workspaceId
  const workspaceEntries = new Map()
  // Canonical realpath -> registered workspaceId reverse index
  const workspaceIdByRealPath = new Map()
  // Unified `/api/phytory` family routers keyed by normalized mountPrefix
  const phytoryRoutersByPrefix = new Map()
  // Active module disposers registered via `mountRouteModule`
  const mountedDisposers = new Set()
  let disposed = false

  function configure(nextConfig = {}) {
    if (!nextConfig || typeof nextConfig !== 'object') return
    if (typeof nextConfig.hostInstanceId === 'string' && nextConfig.hostInstanceId.trim()) {
      hostInstanceId = nextConfig.hostInstanceId.trim()
    }
    if (typeof nextConfig.watcherDebounceMs === 'number' && Number.isFinite(nextConfig.watcherDebounceMs)) {
      watcherDebounceMs = nextConfig.watcherDebounceMs
    }
    if (typeof nextConfig.now === 'function') {
      nowFn = nextConfig.now
    }
    if (typeof nextConfig.isSessionAlive === 'function') {
      isSessionAliveFn = nextConfig.isSessionAlive
    }
    if (Array.isArray(nextConfig.trustedHosts) && nextConfig.trustedHosts.length > 0) {
      trustedHosts = [...new Set([...trustedHosts, ...nextConfig.trustedHosts])]
    }
  }

  function recordWorkspaceMapping(workspaceId, workspacePath) {
    const real = tryRealpathSync(workspacePath)
    if (real && isNonEmptyString(workspaceId) && !workspaceId.startsWith('path:')) {
      workspaceIdByRealPath.set(real, workspaceId.trim())
    }
    return real
  }

  function findRegisteredWorkspaceByPath(candidatePath) {
    const targetReal = tryRealpathSync(candidatePath)
    if (!targetReal) return null

    const registry = safeService(ctx, 'workspaceRegistry')
    const cachedId = workspaceIdByRealPath.get(targetReal)
    if (cachedId) {
      if (registry && typeof registry.get === 'function') {
        const ws = registry.get(cachedId)
        if (ws && isNonEmptyString(ws.path) && tryRealpathSync(ws.path) === targetReal) {
          return {
            workspaceId: cachedId,
            workspacePath: ws.path,
            workspaceReal: targetReal,
            workspace: ws,
          }
        }
      } else {
        return {
          workspaceId: cachedId,
          workspacePath: candidatePath,
          workspaceReal: targetReal,
          workspace: { id: cachedId, path: candidatePath },
        }
      }
    }

    if (registry && typeof registry.list === 'function') {
      let listed = []
      try {
        listed = registry.list()
      } catch {
        listed = []
      }
      if (Array.isArray(listed)) {
        for (const ws of listed) {
          if (!ws || !isNonEmptyString(ws.id) || !isNonEmptyString(ws.path)) continue
          const wsReal = tryRealpathSync(ws.path)
          if (wsReal === targetReal) {
            workspaceIdByRealPath.set(targetReal, ws.id.trim())
            return {
              workspaceId: ws.id.trim(),
              workspacePath: ws.path,
              workspaceReal: targetReal,
              workspace: ws,
            }
          }
        }
      }
    }

    return null
  }

  function resolveHttpWorkspace(rawWorkspaceId, options = {}) {
    const workspaceId = validateWorkspaceId(rawWorkspaceId, options)
    const workspace = resolveWorkspace(ctx, workspaceId, options)
    const workspaceReal = recordWorkspaceMapping(workspaceId, workspace.path)
    return {
      workspaceId,
      workspacePath: workspace.path,
      workspaceReal,
      workspace,
    }
  }

  function resolveOptionalHttpWorkspace(rawWorkspaceId) {
    if (!isNonEmptyString(rawWorkspaceId)) return null
    if (/[\0/\\]/.test(rawWorkspaceId)) {
      throw new HostRouteError(400, '无效的 workspaceId')
    }
    const workspaceId = rawWorkspaceId.trim()
    const registry = safeService(ctx, 'workspaceRegistry')
    if (!registry || typeof registry.get !== 'function') return null
    const workspace = registry.get(workspaceId)
    if (!workspace || !isNonEmptyString(workspace.path)) return null
    const workspaceReal = recordWorkspaceMapping(workspaceId, workspace.path)
    return {
      workspaceId,
      workspacePath: workspace.path,
      workspaceReal,
      workspace,
    }
  }

  /**
   * Deterministic workspace resolver shared by all Phytory `dsh` tools.
   * Priority:
   *   1. Explicit `workspaceId` resolved via `workspaceRegistry`.
   *   2. Explicit `workspacePath` / `cwd` / `workingDirectory.defaultDirectory` / `defaultCwd`,
   *      reverse-matched against `workspaceRegistry` realpaths so mutations share the registered
   *      workspace's monotonic revision, SQLite index, and active SSE subscribers.
   */
  function resolveToolWorkspace({
    workspaceId = null,
    workspacePath = null,
    cwd = null,
    defaultCwd = null,
    allowUnregisteredPath = true,
    allowPathFallbackOnUnknownId = false,
  } = {}) {
    if (isNonEmptyString(workspaceId)) {
      const cleanId = validateWorkspaceId(workspaceId)
      const registry = safeService(ctx, 'workspaceRegistry')
      const ws = registry && typeof registry.get === 'function' ? registry.get(cleanId) : null
      if (ws && isNonEmptyString(ws.path)) {
        const workspaceReal = recordWorkspaceMapping(cleanId, ws.path)
        return {
          workspaceId: cleanId,
          workspacePath: ws.path,
          workspaceReal,
          workspace: ws,
          registered: true,
        }
      }
      if (!allowPathFallbackOnUnknownId || !isNonEmptyString(workspacePath)) {
        throw new HostRouteError(404, `未找到本地工作区：${cleanId}`, {
          code: 'WORKSPACE_NOT_FOUND',
        })
      }
    }

    const workingDir = safeService(ctx, 'workingDirectory')
    const rawPath = [
      workspacePath,
      cwd,
      workingDir?.defaultDirectory,
      defaultCwd,
    ].find(isNonEmptyString)

    if (!rawPath) {
      throw new HostRouteError(400, '缺少有效的 workspaceId 或 workspacePath', {
        code: 'WORKSPACE_REQUIRED',
      })
    }

    const trimmedPath = rawPath.trim()
    const registered = findRegisteredWorkspaceByPath(trimmedPath)
    if (registered) {
      return { ...registered, registered: true }
    }

    if (!allowUnregisteredPath) {
      throw new HostRouteError(404, '未找到对应的本地工作区。', {
        code: 'WORKSPACE_NOT_FOUND',
      })
    }

    const workspaceReal = tryRealpathSync(trimmedPath)
    return {
      workspaceId: `path:${workspaceReal}`,
      workspacePath: trimmedPath,
      workspaceReal,
      workspace: { id: `path:${workspaceReal}`, path: trimmedPath },
      registered: false,
    }
  }

  function getOrCreateEntry(workspaceId, workspacePath, workspaceReal) {
    const real = workspaceReal ?? tryRealpathSync(workspacePath)
    recordWorkspaceMapping(workspaceId, workspacePath)

    // If a fallback `path:<real>` entry already tracked revisions/subscribers before the
    // workspace was accessed by its registered `workspaceId`, migrate it seamlessly.
    const pathKey = real ? `path:${real}` : null
    if (pathKey && workspaceId !== pathKey && workspaceEntries.has(pathKey) && !workspaceEntries.has(workspaceId)) {
      const migrated = workspaceEntries.get(pathKey)
      workspaceEntries.delete(pathKey)
      migrated.workspaceId = workspaceId
      migrated.workspacePath = workspacePath
      migrated.workspaceReal = real
      workspaceEntries.set(workspaceId, migrated)
      return migrated
    }

    let entry = workspaceEntries.get(workspaceId)
    if (!entry || (real && entry.workspaceReal && entry.workspaceReal !== real)) {
      if (entry?.watcher) {
        entry.watcher.close()
        entry.watcher = null
      }
      entry = {
        workspaceId,
        workspacePath,
        workspaceReal: real,
        revision: 0,
        lastWrittenRevision: 0,
        lastFingerprint: null,
        lastSnapshot: null,
        subscribers: new Set(),
        watcher: null,
      }
      workspaceEntries.set(workspaceId, entry)
    } else {
      entry.workspacePath = workspacePath
      if (real) entry.workspaceReal = real
    }
    return entry
  }

  function broadcastToSubscribers(entry, snapshot) {
    if (!entry || entry.subscribers.size === 0) return
    const payload = createSseEventPayload(snapshot)
    for (const sub of [...entry.subscribers]) {
      try {
        sub.write(payload)
      } catch {
        entry.subscribers.delete(sub)
      }
    }
  }

  async function refreshWorkspace(workspaceId, workspacePath, {
    reclaimLeases = false,
    forceBump = true,
    broadcast = true,
    broadcastOnChangeOnly = false,
    ensureIndexExists = true,
    onlyIfInitialized = false,
    dedupeIfUnchanged = false,
  } = {}) {
    const workspaceReal = tryRealpathSync(workspacePath)
    if (!workspaceReal) {
      throw new HostRouteError(400, '无效的工作区路径')
    }

    // Re-resolve fallback path keys if the workspace is now known in the registry.
    let canonicalId = workspaceId
    if (!isNonEmptyString(canonicalId) || canonicalId.startsWith('path:')) {
      const registered = findRegisteredWorkspaceByPath(workspacePath)
      if (registered) canonicalId = registered.workspaceId
      else if (!isNonEmptyString(canonicalId)) canonicalId = `path:${workspaceReal}`
    }

    return withSerialLock(`phytory-hub:${workspaceReal}`, async () => {
      const entry = getOrCreateEntry(canonicalId, workspacePath, workspaceReal)

      if (entry.revision === 0) {
        const persistedRev = readPersistedIndexRevision(workspaceReal)
        if (persistedRev > 0) entry.revision = persistedRev
      }

      const truth = await scanPhytoryTruth(workspaceReal)
      if (!truth.initialized) {
        if (onlyIfInitialized) return null
        const candidate = deriveSnapshotFromTruth(
          entry.workspaceId,
          truth,
          { activeLeases: {}, recoverableIds: [] },
          entry.revision,
        )
        const fp = computePhytorySnapshotFingerprint(candidate)
        const changed = entry.lastFingerprint === null || fp !== entry.lastFingerprint
        if (dedupeIfUnchanged && !changed) {
          return entry.lastSnapshot ?? { ...candidate, revision: Math.max(1, entry.revision) }
        }
        if (forceBump || changed || entry.revision === 0) {
          entry.revision += 1
        }
        const snapshot = { ...candidate, revision: entry.revision }
        entry.lastFingerprint = fp
        entry.lastSnapshot = snapshot
        if (broadcast && (!broadcastOnChangeOnly || changed)) {
          broadcastToSubscribers(entry, snapshot)
        }
        return snapshot
      }

      const leaseState = reclaimLeases
        ? await reclaimExpiredLeases(truth.workspacePath, {
            hostInstanceId,
            now: nowFn,
            isSessionAlive: isSessionAliveFn,
          })
        : await listExecutionLeases(truth.workspacePath)

      const candidate = deriveSnapshotFromTruth(entry.workspaceId, truth, leaseState, entry.revision)
      const fp = computePhytorySnapshotFingerprint(candidate)
      const changed = entry.lastFingerprint === null || fp !== entry.lastFingerprint
      const dbMissing = ensureIndexExists && !existsSync(join(truth.workspacePath, '.phytory', 'runtime', 'index.sqlite'))

      // Deduplicate self-triggered `fs.watch` debounce ticks when truth/leases match
      // the snapshot we already indexed & broadcast.
      if (dedupeIfUnchanged && !changed && !dbMissing) {
        return entry.lastSnapshot ?? { ...candidate, revision: Math.max(1, entry.revision) }
      }

      if (forceBump || changed || entry.revision === 0) {
        entry.revision += 1
      }

      const snapshot = { ...candidate, revision: entry.revision }

      if (forceBump || changed || dbMissing || entry.lastWrittenRevision !== entry.revision) {
        await persistPhytorySnapshotIndex(truth.workspacePath, snapshot)
        entry.lastWrittenRevision = entry.revision
      }

      entry.lastFingerprint = fp
      entry.lastSnapshot = snapshot

      if (entry.watcher && (changed || forceBump)) {
        await entry.watcher.refreshDirs().catch(() => {})
      }

      if (broadcast && (!broadcastOnChangeOnly || changed)) {
        broadcastToSubscribers(entry, snapshot)
      }

      return snapshot
    })
  }

  async function refreshAndBroadcast(workspaceId, workspacePath, {
    reclaimLeases = false,
    onlyIfInitialized = false,
    forceBump = false,
  } = {}) {
    return refreshWorkspace(workspaceId, workspacePath, {
      reclaimLeases,
      forceBump,
      broadcast: true,
      broadcastOnChangeOnly: !forceBump,
      ensureIndexExists: true,
      onlyIfInitialized,
      dedupeIfUnchanged: !forceBump,
    })
  }

  async function notifyMutationByPath(workspacePath, {
    workspaceId = null,
    reclaimLeases = false,
    onlyIfInitialized = false,
  } = {}) {
    if (!isNonEmptyString(workspacePath)) return null
    const resolved = isNonEmptyString(workspaceId)
      ? { workspaceId: workspaceId.trim(), workspacePath: workspacePath.trim() }
      : (findRegisteredWorkspaceByPath(workspacePath) ?? {
          workspaceId: `path:${tryRealpathSync(workspacePath)}`,
          workspacePath: workspacePath.trim(),
        })
    return refreshAndBroadcast(resolved.workspaceId, resolved.workspacePath, {
      reclaimLeases,
      onlyIfInitialized,
    })
  }

  async function getSnapshot(workspaceId, workspacePath, {
    reclaimLeases = true,
    rebuild = false,
  } = {}) {
    return refreshWorkspace(workspaceId, workspacePath, {
      reclaimLeases,
      forceBump: Boolean(rebuild),
      broadcast: true,
      broadcastOnChangeOnly: !rebuild,
      ensureIndexExists: true,
      dedupeIfUnchanged: false,
    })
  }

  /**
   * Strictly read-only snapshot derivation for Workspace Report Stage (`buildWorkspaceProgressCard`).
   * Never initializes `.phytory/`, never writes SQLite, never reclaims leases, and never broadcasts SSE.
   */
  async function getReadOnlySnapshot(workspaceId, workspacePath) {
    if (!isNonEmptyString(workspacePath)) return null
    const phytoryDir = join(workspacePath, '.phytory')
    const lst = await lstat(phytoryDir).catch(() => null)
    if (!lst || lst.isSymbolicLink() || !lst.isDirectory()) return null

    const truth = await scanPhytoryTruth(workspacePath).catch(() => null)
    if (!truth) return null
    const canonicalId = isNonEmptyString(workspaceId)
      ? workspaceId.trim()
      : (findRegisteredWorkspaceByPath(workspacePath)?.workspaceId ?? 'local')
    const entry = workspaceEntries.get(canonicalId)
    const revision = Math.max(1, entry?.revision ?? readPersistedIndexRevision(truth.workspacePath) ?? 1)
    return deriveSnapshotFromTruth(canonicalId, truth, null, revision)
  }

  async function ensureWatcher(workspaceId, workspacePath) {
    const workspaceReal = tryRealpathSync(workspacePath)
    const entry = getOrCreateEntry(workspaceId, workspacePath, workspaceReal)
    if (!entry.watcher && !disposed) {
      entry.watcher = createPhytoryRecursiveWatcher(
        workspacePath,
        () => {
          if (disposed) return
          void refreshWorkspace(entry.workspaceId, entry.workspacePath, {
            reclaimLeases: false,
            forceBump: false,
            broadcast: true,
            broadcastOnChangeOnly: true,
            ensureIndexExists: true,
            dedupeIfUnchanged: true,
          }).catch(() => {})
        },
        { debounceMs: watcherDebounceMs },
      )
      await entry.watcher.ready
    } else if (entry.watcher) {
      await entry.watcher.refreshDirs()
    }
    return entry
  }

  function detachSubscriber(entry, subscriber, keepAliveTimer) {
    if (keepAliveTimer) clearInterval(keepAliveTimer)
    entry.subscribers.delete(subscriber)
    if (entry.subscribers.size === 0 && entry.watcher) {
      entry.watcher.close()
      entry.watcher = null
    }
  }

  async function subscribeSseNode(workspaceId, workspacePath, req, res) {
    const entry = await ensureWatcher(workspaceId, workspacePath)

    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    })

    const subscriber = {
      write(chunk) {
        res.write(chunk)
      },
      close() {
        try {
          res.end()
        } catch {
          // Ignore close errors on already-ended streams
        }
      },
    }

    entry.subscribers.add(subscriber)

    let cleaned = false
    const keepAlive = setInterval(() => {
      try {
        res.write(': keepalive\n\n')
      } catch {
        // Closed streams detach below
      }
    }, SSE_KEEPALIVE_MS)
    keepAlive.unref?.()

    const cleanup = () => {
      if (cleaned) return
      cleaned = true
      detachSubscriber(entry, subscriber, keepAlive)
    }

    req.on?.('close', cleanup)

    const initialSnapshot = await refreshWorkspace(entry.workspaceId, entry.workspacePath, {
      reclaimLeases: true,
      forceBump: false,
      broadcast: false,
      ensureIndexExists: true,
      dedupeIfUnchanged: false,
    })

    if (!cleaned) {
      try {
        res.write(createSseEventPayload(initialSnapshot))
      } catch {
        cleanup()
      }
    }
  }

  async function subscribeSseFetch(workspaceId, workspacePath, request) {
    const entry = await ensureWatcher(workspaceId, workspacePath)
    const encoder = new TextEncoder()
    let subscriber = null
    let keepAlive = null
    let cleaned = false

    const cleanup = () => {
      if (cleaned) return
      cleaned = true
      if (subscriber) detachSubscriber(entry, subscriber, keepAlive)
      else if (keepAlive) clearInterval(keepAlive)
    }

    const initialSnapshot = await refreshWorkspace(entry.workspaceId, entry.workspacePath, {
      reclaimLeases: true,
      forceBump: false,
      broadcast: false,
      ensureIndexExists: true,
      dedupeIfUnchanged: false,
    })

    const stream = new ReadableStream({
      start(controller) {
        subscriber = {
          write(chunk) {
            if (cleaned) return
            controller.enqueue(encoder.encode(chunk))
          },
          close() {
            if (cleaned) return
            cleanup()
            try {
              controller.close()
            } catch {
              // Ignore already-closed controller
            }
          },
        }
        entry.subscribers.add(subscriber)
        controller.enqueue(encoder.encode(createSseEventPayload(initialSnapshot)))

        keepAlive = setInterval(() => {
          if (cleaned) return
          try {
            controller.enqueue(encoder.encode(': keepalive\n\n'))
          } catch {
            cleanup()
          }
        }, SSE_KEEPALIVE_MS)
        keepAlive.unref?.()

        if (request?.signal) {
          if (request.signal.aborted) {
            cleanup()
            try { controller.close() } catch { /* ignore */ }
          } else {
            request.signal.addEventListener('abort', () => {
              cleanup()
              try { controller.close() } catch { /* ignore */ }
            }, { once: true })
          }
        }
      },
      cancel() {
        cleanup()
      },
    })

    return new Response(stream, {
      status: 200,
      headers: {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      },
    })
  }

  // --- Order-independent unified `/api/phytory` route dispatcher ---

  function getOrCreatePhytoryRouter(mountPrefix) {
    const prefix = normalizeMountPrefix(mountPrefix)
    let router = phytoryRoutersByPrefix.get(prefix)
    if (router) return router

    const entries = new Map() // cleanBasePath -> { cleanBasePath, fullPrefix, exact, nodeHandler, fetchHandler }
    let unregisterWebServer = null

    const matchEntry = (pathname) => {
      let bestExact = null
      let bestPrefix = null
      for (const entry of entries.values()) {
        const matchesExact = pathname === entry.fullPrefix || pathname === entry.cleanBasePath
        if (matchesExact) {
          if (!bestExact || entry.fullPrefix.length > bestExact.fullPrefix.length) {
            bestExact = entry
          }
          continue
        }
        if (entry.exact) continue
        const matchesPrefix =
          pathname.startsWith(`${entry.fullPrefix}/`)
          || pathname.startsWith(`${entry.cleanBasePath}/`)
        if (matchesPrefix) {
          if (!bestPrefix || entry.fullPrefix.length > bestPrefix.fullPrefix.length) {
            bestPrefix = entry
          }
        }
      }
      return bestExact ?? bestPrefix
    }

    const dispatchNode = async (req, res) => {
      try {
        let pathname = ''
        try {
          pathname = new URL(req.url ?? '', 'http://localhost').pathname
        } catch {
          throw new HostRouteError(400, 'invalid request URL')
        }
        const matched = matchEntry(pathname)
        if (matched) {
          return await matched.nodeHandler(req, res)
        }
        fence(req, trustedHostSet(trustedHosts), { requireOriginForNonGet: true })
        return sendJson(res, 404, { error: '未找到对应的工作项接口' })
      } catch (error) {
        if (res.headersSent || res.writableEnded) return
        if (error instanceof HostRouteError) {
          return sendJson(res, error.status, formatHostRouteErrorBody(error), error.headers)
        }
        return sendJson(res, 500, { error: '本地工作项真源服务处理失败' })
      }
    }

    const dispatchFetch = async (request) => {
      let pathname = ''
      try {
        pathname = new URL(request.url).pathname
      } catch {
        return new Response(JSON.stringify({ error: 'invalid request URL' }), {
          status: 400,
          headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
        })
      }
      const matched = matchEntry(pathname)
      if (matched) {
        return matched.fetchHandler(request)
      }
      return new Response(JSON.stringify({ error: '未找到对应的工作项接口' }), {
        status: 404,
        headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
      })
    }

    router = {
      prefix,
      rootPath: `${prefix}${PHYTORY_ROOT_API_PATH}`,
      entries,
      dispatchNode,
      dispatchFetch,
      ensureWebServerMounted() {
        if (unregisterWebServer) return true
        const webServer = safeService(ctx, 'webServer')
        if (!webServer || typeof webServer.register !== 'function') return false
        unregisterWebServer = webServer.register({
          kind: 'prefix',
          path: router.rootPath,
          handler: dispatchNode,
        })
        return true
      },
      maybeUnmountWebServer() {
        if (entries.size > 0 || !unregisterWebServer) return
        const fn = unregisterWebServer
        unregisterWebServer = null
        if (typeof fn === 'function') fn()
      },
      dispose() {
        entries.clear()
        if (unregisterWebServer) {
          const fn = unregisterWebServer
          unregisterWebServer = null
          if (typeof fn === 'function') fn()
        }
      },
    }

    phytoryRoutersByPrefix.set(prefix, router)
    return router
  }

  /**
   * Mount a Phytory route module onto the hub's order-independent dual-transport layer:
   * - `/api/phytory` and `/api/phytory/<subpath>` modules register into the hub's shared
   *   exact-first + longest-prefix dispatcher (single `webServer` prefix registration),
   *   so registration order in `index.mjs` or tests NEVER shadows sibling subpaths.
   * - Sibling prefixes (`/api/phytory-triage`, `/api/phytory-retro`, `/api/phytory-handoff`)
   *   mount via `mountDualTransportRoutes` (`webServer` prefix + `connection.fetch` exact routes).
   * - Both families register all static exact `/api/...` routes on `ctx.connection.fetch` and
   *   fall back to `ctx.server.route` ONLY when neither `webServer` nor `connection` exists.
   */
  function mountRouteModule({
    basePath,
    routes = [],
    mountPrefix,
    trustedHosts: routeTrustedHosts,
    maxBodyBytes,
    bodyMessages,
    notFoundMessage,
    allowBareSubpaths = true,
    requireOriginForNonGetOnNode = true,
    requireOriginForNonGetOnFetch = false,
    onUnexpectedError = null,
    webServerKind = 'prefix',
    webServerLabel = 'phytory host routes',
    allowLegacyServerRouteFallback = true,
    nodeHandler: existingNodeHandler = null,
    fetchHandler: existingFetchHandler = null,
    extraDisposers = [],
  }) {
    const cleanBasePath = normalizeNamespaceBasePath(basePath)
    const prefix = normalizeMountPrefix(mountPrefix)
    const mergedTrustedHosts = [
      ...trustedHosts,
      ...(Array.isArray(routeTrustedHosts) ? routeTrustedHosts : []),
    ]
    if (Array.isArray(routeTrustedHosts) && routeTrustedHosts.length > 0) {
      trustedHosts = [...new Set(mergedTrustedHosts)]
    }

    const built = (existingNodeHandler && existingFetchHandler)
      ? { nodeHandler: existingNodeHandler, fetchHandler: existingFetchHandler }
      : createDualTransportHandlers({
          basePath: cleanBasePath,
          routes,
          mountPrefix: prefix,
          trustedHosts: mergedTrustedHosts,
          ...(maxBodyBytes !== undefined ? { maxBodyBytes } : {}),
          ...(bodyMessages ? { bodyMessages } : {}),
          ...(notFoundMessage ? { notFoundMessage } : {}),
          allowBareSubpaths,
          requireOriginForNonGetOnNode,
          requireOriginForNonGetOnFetch,
          onUnexpectedError,
        })
    const nodeHandler = existingNodeHandler ?? built.nodeHandler
    const fetchHandler = existingFetchHandler ?? built.fetchHandler

    if (!isPhytoryFamilyBasePath(cleanBasePath)) {
      const disposeSibling = mountDualTransportRoutes(ctx, {
        basePath: cleanBasePath,
        webServerKind,
        webServerLabel,
        routes,
        mountPrefix: prefix,
        trustedHosts: mergedTrustedHosts,
        ...(maxBodyBytes !== undefined ? { maxBodyBytes } : {}),
        ...(bodyMessages ? { bodyMessages } : {}),
        ...(notFoundMessage ? { notFoundMessage } : {}),
        allowBareSubpaths,
        requireOriginForNonGetOnNode,
        requireOriginForNonGetOnFetch,
        onUnexpectedError,
        allowLegacyServerRouteFallback,
        nodeHandler,
        fetchHandler,
        extraDisposers,
      })
      const wrappedDispose = () => {
        mountedDisposers.delete(wrappedDispose)
        disposeSibling()
      }
      mountedDisposers.add(wrappedDispose)
      return { nodeHandler, fetchHandler, dispose: wrappedDispose }
    }

    // Belongs to `/api/phytory` family -> mount into shared order-independent router!
    const router = getOrCreatePhytoryRouter(prefix)
    const localDisposers = Array.isArray(extraDisposers) ? [...extraDisposers] : []
    const entry = {
      cleanBasePath,
      fullPrefix: `${prefix}${cleanBasePath}`,
      exact: webServerKind === 'exact',
      nodeHandler,
      fetchHandler,
    }

    // 1) Mount static exact routes onto `ctx.connection.fetch` (without touching webServer)
    const disposeConn = mountDualTransportRoutes(ctx, {
      basePath: cleanBasePath,
      routes,
      mountPrefix: prefix,
      trustedHosts: mergedTrustedHosts,
      mountWebServer: false,
      allowLegacyServerRouteFallback: false,
      webServerLabel,
      nodeHandler,
      fetchHandler,
    })
    localDisposers.push(disposeConn)

    // 2) Mount onto unified `/api/phytory` webServer prefix dispatcher (or legacy `ctx.server.route`)
    const hasConnection = Boolean(disposeConn.connectionMounted || safeService(ctx, 'connection')?.fetch?.register)
    const hasWebServer = Boolean(safeService(ctx, 'webServer')?.register)

    const mountNamespace = () => {
      router.entries.set(cleanBasePath, entry)
      if (hasWebServer) {
        router.ensureWebServerMounted()
      }
      let disposeLegacy = null
      if (!hasWebServer && !hasConnection && allowLegacyServerRouteFallback) {
        const legacyServer = safeService(ctx, 'server')
        if (legacyServer && typeof legacyServer.route === 'function') {
          disposeLegacy = legacyServer.route(entry.fullPrefix, nodeHandler)
        }
      }
      return () => {
        if (typeof disposeLegacy === 'function') disposeLegacy()
        if (router.entries.get(cleanBasePath) === entry) {
          router.entries.delete(cleanBasePath)
        }
        router.maybeUnmountWebServer()
      }
    }

    const disposeNamespace = typeof ctx?.effect === 'function'
      ? ctx.effect(mountNamespace, webServerLabel)
      : mountNamespace()
    if (typeof disposeNamespace === 'function') localDisposers.push(disposeNamespace)

    let moduleDisposed = false
    const dispose = () => {
      if (moduleDisposed) return
      moduleDisposed = true
      mountedDisposers.delete(dispose)
      for (const fn of localDisposers.reverse()) {
        if (typeof fn === 'function') fn()
      }
    }
    mountedDisposers.add(dispose)

    return { nodeHandler, fetchHandler, dispose }
  }

  async function dispose() {
    if (disposed) return
    disposed = true
    if (ctx && typeof ctx === 'object' && HUBS_BY_CTX.get(ctx) === hub) {
      HUBS_BY_CTX.delete(ctx)
    }
    for (const fn of [...mountedDisposers].reverse()) {
      try {
        fn()
      } catch {
        // Best-effort cleanup
      }
    }
    mountedDisposers.clear()
    for (const router of phytoryRoutersByPrefix.values()) {
      router.dispose()
    }
    phytoryRoutersByPrefix.clear()
    for (const entry of workspaceEntries.values()) {
      if (entry.watcher) {
        entry.watcher.close()
        entry.watcher = null
      }
      for (const sub of [...entry.subscribers]) {
        sub.close()
      }
      entry.subscribers.clear()
    }
    workspaceEntries.clear()
    workspaceIdByRealPath.clear()
  }

  const hub = {
    configure,
    resolveHttpWorkspace,
    resolveOptionalHttpWorkspace,
    resolveToolWorkspace,
    findRegisteredWorkspaceByPath,
    refreshWorkspace,
    refreshAndBroadcast,
    notifyMutation: refreshAndBroadcast,
    notifyMutationByPath,
    getSnapshot,
    getReadOnlySnapshot,
    ensureWatcher,
    subscribeSseNode,
    subscribeSseFetch,
    mountRouteModule,
    getUnifiedPhytoryHandlers(mountPrefix) {
      const router = getOrCreatePhytoryRouter(mountPrefix)
      return {
        nodeHandler: router.dispatchNode,
        fetchHandler: router.dispatchFetch,
        rootPath: router.rootPath,
      }
    },
    listMountedNamespaces(mountPrefix) {
      const router = phytoryRoutersByPrefix.get(normalizeMountPrefix(mountPrefix))
      return router ? [...router.entries.keys()].sort() : []
    },
    getWorkspaceRevision(workspaceId) {
      return workspaceEntries.get(workspaceId)?.revision ?? 0
    },
    getSubscriberCount(workspaceId) {
      return workspaceEntries.get(workspaceId)?.subscribers.size ?? 0
    },
    acquireLease(workspacePath, body) {
      return acquireExecutionLease(workspacePath, body, { hostInstanceId, now: nowFn })
    },
    heartbeatLease(workspacePath, body) {
      return heartbeatExecutionLease(workspacePath, body, { now: nowFn })
    },
    releaseLease(workspacePath, body) {
      return releaseExecutionLease(workspacePath, body)
    },
    reclaimLeases(workspacePath) {
      return reclaimExpiredLeases(workspacePath, {
        hostInstanceId,
        now: nowFn,
        isSessionAlive: isSessionAliveFn,
      })
    },
    dispose,
  }

  return hub
}

/**
 * Resolve an explicit `{ hub }` / `{ phytoryHub }` from `config`, or lazily attach
 * one shared hub instance per `ctx` so standalone unit tests and multi-module setups
 * stay 100% backward-compatible while automatically sharing one truth hub per host ctx.
 */
export function resolvePhytoryWorkspaceHub(ctx, config = {}) {
  const explicit = config?.hub ?? config?.phytoryHub ?? null
  if (explicit) {
    if (typeof explicit.configure === 'function') explicit.configure(config)
    return { hub: explicit, owned: false }
  }
  if (ctx && typeof ctx === 'object') {
    let existing = HUBS_BY_CTX.get(ctx)
    if (existing) {
      existing.configure(config)
      return { hub: existing, owned: false }
    }
    existing = createPhytoryWorkspaceHub(ctx, config)
    HUBS_BY_CTX.set(ctx, existing)
    return { hub: existing, owned: true }
  }
  return { hub: createPhytoryWorkspaceHub(ctx, config), owned: true }
}

export function getOrCreatePhytoryWorkspaceHub(ctx, config = {}) {
  return resolvePhytoryWorkspaceHub(ctx, config).hub
}
