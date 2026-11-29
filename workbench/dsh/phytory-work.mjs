/**
 * Host HTTP + SSE routes for `.phytory/` Markdown truth store, derived SQLite index,
 * execution leases, and recursive file watching (`/thoughtdag/api/phytory/*`).
 *
 * Isolated from the append-only human & hypothesis ledgers (ADR-0002).
 */
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  phytoryWorkBasePath,
} from '../../packages/workbench-protocols/src/phytory-work-contract.mjs'
import {
  HostRouteError,
  failHostRoute as fail,
  fence,
  safeService,
  sendJson as send,
  trustedHostSet,
} from './host-utils.mjs'
import { rebuildPhytoryIndex } from './phytory-index.mjs'
import {
  acquireExecutionLease,
  heartbeatExecutionLease,
  reclaimExpiredLeases,
  releaseExecutionLease,
} from './phytory-locks.mjs'
import {
  createContextPointer,
  createWorkItem,
  deleteWorkItemFile,
  getWorkspaceGitInfo,
  initPhytoryWorkspace,
  isPhytoryInitialized,
  resolveSafeWorkspaceFile,
  updateWorkItem,
} from './phytory-store.mjs'
import { createPhytoryRecursiveWatcher } from './phytory-watcher.mjs'
import { handlePhytoryDiagnosticRoute } from './phytory-diagnostics.mjs'

function openWithSystemDefault(absolutePath) {
  if (process.env.PHYTORY_DISABLE_SYSTEM_OPEN === '1') {
    return Promise.resolve({ opened: false })
  }
  return new Promise(resolveOpen => {
    const cmd = process.platform === 'darwin'
      ? 'open'
      : process.platform === 'win32'
        ? 'cmd'
        : 'xdg-open'
    const args = process.platform === 'win32'
      ? ['/c', 'start', '', absolutePath]
      : [absolutePath]
    try {
      const child = spawn(cmd, args, { detached: true, stdio: 'ignore' })
      child.once('error', () => resolveOpen({ opened: false }))
      child.unref()
      resolveOpen({ opened: true })
    } catch {
      resolveOpen({ opened: false })
    }
  })
}

const MAX_JSON_BODY = 2 * 1024 * 1024

async function readJsonBody(req) {
  let size = 0
  const chunks = []
  for await (const chunk of req) {
    const buf = Buffer.from(chunk)
    size += buf.length
    if (size > MAX_JSON_BODY) fail(413, '请求体过大')
    chunks.push(buf)
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim()
  if (!raw) return {}
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    fail(400, '请求体不是合法的 JSON')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    fail(400, '请求体必须是 JSON 对象')
  }
  return parsed
}

function validateWorkspaceId(raw) {
  if (typeof raw !== 'string' || !raw.trim() || /[\0/\\]/.test(raw)) {
    fail(400, '无效的 workspaceId')
  }
  return raw.trim()
}

function resolveWorkspace(ctx, workspaceId) {
  const registry = safeService(ctx, 'workspaceRegistry')
  if (!registry || typeof registry.get !== 'function') {
    fail(503, '工作区注册表不可用')
  }
  const workspace = registry.get(workspaceId)
  if (!workspace || typeof workspace.path !== 'string' || !workspace.path.trim()) {
    fail(404, `未找到本地工作区：${workspaceId}`)
  }
  return workspace
}

export function createPhytoryWorkHandler(ctx, config = {}) {
  const prefix = phytoryWorkBasePath(config.mountPrefix)
  const trusted = trustedHostSet(config.trustedHosts)
  const hostInstanceId = config.hostInstanceId ?? `host-${process.pid}-${randomUUID().slice(0, 8)}`
  const watcherDebounceMs = typeof config.watcherDebounceMs === 'number' ? config.watcherDebounceMs : 80
  const now = typeof config.now === 'function' ? config.now : () => Date.now()

  const defaultIsSessionAlive = lease => {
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
  const isSessionAlive = typeof config.isSessionAlive === 'function'
    ? config.isSessionAlive
    : defaultIsSessionAlive

  // Per-workspace revision counter, SSE subscribers, and recursive watcher handle.
  const workspaceHubs = new Map()

  const getHub = (workspaceId, workspacePath) => {
    let hub = workspaceHubs.get(workspaceId)
    if (!hub || hub.workspacePath !== workspacePath) {
      if (hub?.watcher) hub.watcher.close()
      hub = {
        workspaceId,
        workspacePath,
        revision: 0,
        subscribers: new Set(),
        watcher: null,
      }
      workspaceHubs.set(workspaceId, hub)
    }
    return hub
  }

  const refreshAndBroadcast = async (workspaceId, workspacePath, { reclaimLeases = true } = {}) => {
    const hub = getHub(workspaceId, workspacePath)
    hub.revision += 1
    const snapshot = await rebuildPhytoryIndex(workspacePath, workspaceId, {
      revision: hub.revision,
      reclaimLeases,
      hostInstanceId,
      now,
      isSessionAlive,
    })
    if (hub.subscribers.size > 0) {
      const payload = `data: ${JSON.stringify({ type: 'snapshot', snapshot })}\n\n`
      for (const res of [...hub.subscribers]) {
        try {
          res.write(payload)
        } catch {
          hub.subscribers.delete(res)
        }
      }
    }
    return snapshot
  }

  const ensureWatcher = async (workspaceId, workspacePath) => {
    const hub = getHub(workspaceId, workspacePath)
    if (!hub.watcher) {
      hub.watcher = createPhytoryRecursiveWatcher(
        workspacePath,
        () => {
          void refreshAndBroadcast(workspaceId, workspacePath, { reclaimLeases: false }).catch(() => {})
        },
        { debounceMs: watcherDebounceMs },
      )
      await hub.watcher.ready
    } else {
      await hub.watcher.refreshDirs()
    }
    return hub
  }

  const dispose = async () => {
    for (const hub of workspaceHubs.values()) {
      if (hub.watcher) hub.watcher.close()
      for (const res of hub.subscribers) {
        try { res.end() } catch { /* ignore */ }
      }
      hub.subscribers.clear()
    }
    workspaceHubs.clear()
  }

  const handler = async function handlePhytoryWork(req, res) {
    try {
      const url = new URL(req.url ?? '', 'http://localhost')
      const subpath = url.pathname.startsWith(prefix) ? (url.pathname.slice(prefix.length) || '/') : url.pathname

      fence(req, trusted, { requireOriginForNonGet: true })

      // GET /status?workspaceId=...
      if (req.method === 'GET' && subpath === '/status') {
        const workspaceId = validateWorkspaceId(url.searchParams.get('workspaceId'))
        const workspace = resolveWorkspace(ctx, workspaceId)
        const gitInfo = await getWorkspaceGitInfo(workspace.path)
        return send(res, 200, {
          workspaceId,
          workspacePath: workspace.path,
          initialized: isPhytoryInitialized(workspace.path),
          ...gitInfo,
        })
      }

      // POST /init
      if (req.method === 'POST' && subpath === '/init') {
        const body = await readJsonBody(req)
        const workspaceId = validateWorkspaceId(body.workspaceId)
        const workspace = resolveWorkspace(ctx, workspaceId)
        await initPhytoryWorkspace(workspace.path)
        const snapshot = await refreshAndBroadcast(workspaceId, workspace.path)
        await ensureWatcher(workspaceId, workspace.path)
        return send(res, 200, snapshot)
      }

      // GET /snapshot?workspaceId=...&rebuild=0|1
      if (req.method === 'GET' && subpath === '/snapshot') {
        const workspaceId = validateWorkspaceId(url.searchParams.get('workspaceId'))
        const workspace = resolveWorkspace(ctx, workspaceId)
        const snapshot = await refreshAndBroadcast(workspaceId, workspace.path, { reclaimLeases: true })
        return send(res, 200, snapshot)
      }

      // GET /events?workspaceId=... (SSE live stream backed by recursive watcher)
      if (req.method === 'GET' && subpath === '/events') {
        const workspaceId = validateWorkspaceId(url.searchParams.get('workspaceId'))
        const workspace = resolveWorkspace(ctx, workspaceId)
        const hub = await ensureWatcher(workspaceId, workspace.path)

        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          connection: 'keep-alive',
          'x-accel-buffering': 'no',
        })

        hub.subscribers.add(res)
        const initialSnapshot = await rebuildPhytoryIndex(workspace.path, workspaceId, {
          revision: Math.max(1, hub.revision),
          reclaimLeases: true,
          hostInstanceId,
          now,
          isSessionAlive,
        })
        res.write(`data: ${JSON.stringify({ type: 'snapshot', snapshot: initialSnapshot })}\n\n`)

        const keepAlive = setInterval(() => {
          try { res.write(': keepalive\n\n') } catch { /* handled on close */ }
        }, 25_000)
        keepAlive.unref?.()

        req.on('close', () => {
          clearInterval(keepAlive)
          hub.subscribers.delete(res)
          if (hub.subscribers.size === 0 && hub.watcher) {
            hub.watcher.close()
            hub.watcher = null
          }
        })
        return
      }

      // POST /index/rebuild
      if (req.method === 'POST' && subpath === '/index/rebuild') {
        const body = await readJsonBody(req)
        const workspaceId = validateWorkspaceId(body.workspaceId)
        const workspace = resolveWorkspace(ctx, workspaceId)
        const snapshot = await refreshAndBroadcast(workspaceId, workspace.path, { reclaimLeases: true })
        return send(res, 200, snapshot)
      }

      // POST /work-items
      if (req.method === 'POST' && subpath === '/work-items') {
        const body = await readJsonBody(req)
        const workspaceId = validateWorkspaceId(body.workspaceId)
        const workspace = resolveWorkspace(ctx, workspaceId)
        const item = await createWorkItem(workspace.path, body)
        const snapshot = await refreshAndBroadcast(workspaceId, workspace.path, { reclaimLeases: false })
        return send(res, 201, { item, snapshot })
      }

      // PATCH or DELETE /work-items/:id
      if (subpath.startsWith('/work-items/')) {
        const rawId = decodeURIComponent(subpath.slice('/work-items/'.length))
        if (req.method === 'PATCH') {
          const body = await readJsonBody(req)
          const workspaceId = validateWorkspaceId(body.workspaceId)
          const workspace = resolveWorkspace(ctx, workspaceId)
          const item = await updateWorkItem(workspace.path, rawId, body)
          const snapshot = await refreshAndBroadcast(workspaceId, workspace.path, { reclaimLeases: false })
          return send(res, 200, { item, snapshot })
        }
        if (req.method === 'DELETE') {
          const body = await readJsonBody(req)
          const workspaceId = validateWorkspaceId(body.workspaceId ?? url.searchParams.get('workspaceId'))
          const workspace = resolveWorkspace(ctx, workspaceId)
          const deleted = await deleteWorkItemFile(workspace.path, rawId, { expectedEtag: body.expectedEtag })
          const snapshot = await refreshAndBroadcast(workspaceId, workspace.path, { reclaimLeases: false })
          return send(res, 200, { ...deleted, snapshot })
        }
      }

      // Six-phase Diagnostic Loop routes under /diagnostics*
      if (subpath === '/diagnostics' || subpath.startsWith('/diagnostics/')) {
        const handled = await handlePhytoryDiagnosticRoute({
          req,
          res,
          subpath,
          readJsonBody,
          validateWorkspaceId,
          resolveWorkspace: wsId => resolveWorkspace(ctx, wsId),
          refreshAndBroadcast,
        })
        if (handled !== false) return handled
      }

      // POST /context-pointers (non-destructive context pointer promotion from Thought Node)
      if (req.method === 'POST' && subpath === '/context-pointers') {
        const body = await readJsonBody(req)
        const workspaceId = validateWorkspaceId(body.workspaceId)
        const workspace = resolveWorkspace(ctx, workspaceId)
        const artifact = await createContextPointer(workspace.path, body)
        const snapshot = await refreshAndBroadcast(workspaceId, workspace.path, { reclaimLeases: false })
        return send(res, 201, { artifact, snapshot })
      }

      // POST /open-file (safe workspace-scoped external editor open for YAML parse-error fallback)
      if (req.method === 'POST' && subpath === '/open-file') {
        const body = await readJsonBody(req)
        const workspaceId = validateWorkspaceId(body.workspaceId)
        const workspace = resolveWorkspace(ctx, workspaceId)
        const resolved = await resolveSafeWorkspaceFile(workspace.path, body.relativePath)
        const openResult = typeof config.openFile === 'function'
          ? await config.openFile({
              workspaceId,
              workspacePath: resolved.workspaceReal,
              relativePath: resolved.relativePath,
              absolutePath: resolved.targetPath,
            })
          : await openWithSystemDefault(resolved.targetPath)
        return send(res, 200, {
          ok: true,
          workspaceId,
          relativePath: resolved.relativePath,
          absolutePath: resolved.targetPath,
          opened: openResult?.opened !== false,
        })
      }

      // Execution lease routes under /locks/*
      if (req.method === 'POST' && subpath === '/locks/acquire') {
        const body = await readJsonBody(req)
        const workspaceId = validateWorkspaceId(body.workspaceId)
        const workspace = resolveWorkspace(ctx, workspaceId)
        const lease = await acquireExecutionLease(workspace.path, body, { hostInstanceId, now })
        return send(res, 200, { lease })
      }
      if (req.method === 'POST' && subpath === '/locks/heartbeat') {
        const body = await readJsonBody(req)
        const workspaceId = validateWorkspaceId(body.workspaceId)
        const workspace = resolveWorkspace(ctx, workspaceId)
        const lease = await heartbeatExecutionLease(workspace.path, body, { now })
        return send(res, 200, { lease })
      }
      if (req.method === 'POST' && subpath === '/locks/release') {
        const body = await readJsonBody(req)
        const workspaceId = validateWorkspaceId(body.workspaceId)
        const workspace = resolveWorkspace(ctx, workspaceId)
        const result = await releaseExecutionLease(workspace.path, body)
        return send(res, 200, result)
      }
      if (req.method === 'POST' && subpath === '/locks/reclaim') {
        const body = await readJsonBody(req)
        const workspaceId = validateWorkspaceId(body.workspaceId)
        const workspace = resolveWorkspace(ctx, workspaceId)
        const result = await reclaimExpiredLeases(workspace.path, {
          hostInstanceId,
          now,
          isSessionAlive,
        })
        return send(res, 200, result)
      }

      fail(404, '未找到对应的工作项接口')
    } catch (error) {
      if (error instanceof HostRouteError) {
        return send(
          res,
          error.status,
          {
            error: error.message,
            ...(error.code ? { code: error.code } : {}),
            ...(error.details ? error.details : {}),
          },
          error.headers,
        )
      }
      return send(res, 500, { error: '本地工作项真源服务处理失败' })
    }
  }

  return { handler, dispose }
}

export function registerPhytoryWork(ctx, config = {}) {
  const prefix = phytoryWorkBasePath(config.mountPrefix)
  const { handler, dispose } = createPhytoryWorkHandler(ctx, config)
  ctx.effect(() => {
    const unregister = ctx.webServer.register({ kind: 'prefix', path: prefix, handler })
    return () => {
      void dispose()
      if (typeof unregister === 'function') unregister()
    }
  }, 'phytory markdown truth store and recursive watcher')
}
