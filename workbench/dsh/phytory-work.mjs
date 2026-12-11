/**
 * Host HTTP + Fetch + SSE routes for `.phytory/` Markdown truth store, derived SQLite index,
 * execution leases, and recursive file watching (`/thoughtdag/api/phytory/*`).
 *
 * Delegates all workspace truth revisions, serialized SQLite rebuilds, recursive watchers,
 * SSE broadcasting, and order-independent dual-transport mounting to `phytory-workspace-hub.mjs`.
 * Isolated from the append-only human & hypothesis ledgers (ADR-0002).
 */
import {
  HOST_ROUTE_RAW_HANDLED,
  createDualTransportHandlers,
  hostJsonResponse,
  openWithSystemDefault,
  resolveSafeWorkspaceFile,
} from './host-utils.mjs'
import { buildPhytoryDiagnosticRoutes } from './phytory-diagnostics.mjs'
import {
  createContextPointer,
  createWorkItem,
  deleteWorkItemFile,
  getWorkspaceGitInfo,
  initPhytoryWorkspace,
  isPhytoryInitialized,
  updateWorkItem,
} from './phytory-store.mjs'
import { resolvePhytoryWorkspaceHub } from './phytory-workspace-hub.mjs'

const PHYTORY_WORK_BASE_PATH = '/api/phytory'

function buildPhytoryWorkRoutes({ hub, config = {}, workflowHooks = null }) {
  return [
    {
      path: '/status',
      methods: ['GET'],
      label: 'phytory work status',
      async handle({ searchParams }) {
        const { workspaceId, workspacePath } = hub.resolveHttpWorkspace(searchParams.get('workspaceId'))
        const gitInfo = await getWorkspaceGitInfo(workspacePath)
        return {
          workspaceId,
          workspacePath,
          initialized: isPhytoryInitialized(workspacePath),
          ...gitInfo,
        }
      },
    },
    {
      path: '/init',
      methods: ['POST'],
      requestBody: 'buffered',
      label: 'phytory work init',
      async handle({ readBody }) {
        const body = await readBody()
        const { workspaceId, workspacePath } = hub.resolveHttpWorkspace(body.workspaceId)
        await initPhytoryWorkspace(workspacePath)
        const snapshot = await hub.refreshAndBroadcast(workspaceId, workspacePath, { reclaimLeases: true })
        await hub.ensureWatcher(workspaceId, workspacePath)
        return snapshot
      },
    },
    {
      path: '/snapshot',
      methods: ['GET'],
      label: 'phytory work snapshot',
      async handle({ searchParams }) {
        const { workspaceId, workspacePath } = hub.resolveHttpWorkspace(searchParams.get('workspaceId'))
        const rebuild = searchParams.get('rebuild') === '1'
        return hub.getSnapshot(workspaceId, workspacePath, { reclaimLeases: true, rebuild })
      },
    },
    {
      path: '/events',
      methods: ['GET'],
      label: 'phytory work sse events',
      async handle({ searchParams, req, res, request, transport }) {
        const { workspaceId, workspacePath } = hub.resolveHttpWorkspace(searchParams.get('workspaceId'))
        if (transport === 'fetch') {
          return hub.subscribeSseFetch(workspaceId, workspacePath, request)
        }
        await hub.subscribeSseNode(workspaceId, workspacePath, req, res)
        return HOST_ROUTE_RAW_HANDLED
      },
    },
    {
      path: '/index/rebuild',
      methods: ['POST'],
      requestBody: 'buffered',
      label: 'phytory work index rebuild',
      async handle({ readBody }) {
        const body = await readBody()
        const { workspaceId, workspacePath } = hub.resolveHttpWorkspace(body.workspaceId)
        return hub.refreshAndBroadcast(workspaceId, workspacePath, { reclaimLeases: true })
      },
    },
    {
      path: '/work-items',
      methods: ['POST'],
      requestBody: 'buffered',
      label: 'phytory work create item',
      async handle({ readBody }) {
        const body = await readBody()
        const { workspaceId, workspacePath } = hub.resolveHttpWorkspace(body.workspaceId)
        const item = await createWorkItem(workspacePath, body)
        const snapshot = await hub.refreshAndBroadcast(workspaceId, workspacePath, { reclaimLeases: false })
        return hostJsonResponse({ item, snapshot }, 201)
      },
    },
    {
      path: '/work-items/:id',
      methods: ['PATCH'],
      label: 'phytory work update item',
      async handle({ params, readBody }) {
        const body = await readBody()
        const { workspaceId, workspacePath } = hub.resolveHttpWorkspace(body.workspaceId)
        const item = await updateWorkItem(workspacePath, params.id, body)
        const snapshot = await hub.refreshAndBroadcast(workspaceId, workspacePath, { reclaimLeases: false })
        return { item, snapshot }
      },
    },
    {
      path: '/work-items/:id',
      methods: ['DELETE'],
      label: 'phytory work delete item',
      async handle({ params, searchParams, readBody }) {
        const body = await readBody()
        const { workspaceId, workspacePath } = hub.resolveHttpWorkspace(
          body.workspaceId ?? searchParams.get('workspaceId'),
        )
        const deleted = await deleteWorkItemFile(workspacePath, params.id, { expectedEtag: body.expectedEtag })
        const snapshot = await hub.refreshAndBroadcast(workspaceId, workspacePath, { reclaimLeases: false })
        return { ...deleted, snapshot }
      },
    },
    ...buildPhytoryDiagnosticRoutes({ hub, workflowHooks }),
    {
      path: '/context-pointers',
      methods: ['POST'],
      requestBody: 'buffered',
      label: 'phytory work create context pointer',
      async handle({ readBody }) {
        const body = await readBody()
        const { workspaceId, workspacePath } = hub.resolveHttpWorkspace(body.workspaceId)
        const artifact = await createContextPointer(workspacePath, body)
        const snapshot = await hub.refreshAndBroadcast(workspaceId, workspacePath, { reclaimLeases: false })
        return hostJsonResponse({ artifact, snapshot }, 201)
      },
    },
    {
      path: '/open-file',
      methods: ['POST'],
      requestBody: 'buffered',
      label: 'phytory work open file',
      async handle({ readBody }) {
        const body = await readBody()
        const { workspaceId, workspacePath } = hub.resolveHttpWorkspace(body.workspaceId)
        const resolved = await resolveSafeWorkspaceFile(workspacePath, body.relativePath, {
          fieldName: 'relativePath',
        })
        const openResult = typeof config.openFile === 'function'
          ? await config.openFile({
              workspaceId,
              workspacePath: resolved.workspaceReal,
              relativePath: resolved.normalizedPath,
              absolutePath: resolved.targetReal,
            })
          : await openWithSystemDefault(resolved.targetReal)
        return {
          ok: true,
          workspaceId,
          relativePath: resolved.normalizedPath,
          absolutePath: resolved.targetReal,
          opened: openResult?.opened !== false,
        }
      },
    },
    {
      path: '/locks/acquire',
      methods: ['POST'],
      requestBody: 'buffered',
      label: 'phytory work lease acquire',
      async handle({ readBody }) {
        const body = await readBody()
        const { workspacePath } = hub.resolveHttpWorkspace(body.workspaceId)
        const lease = await hub.acquireLease(workspacePath, body)
        return { lease }
      },
    },
    {
      path: '/locks/heartbeat',
      methods: ['POST'],
      requestBody: 'buffered',
      label: 'phytory work lease heartbeat',
      async handle({ readBody }) {
        const body = await readBody()
        const { workspacePath } = hub.resolveHttpWorkspace(body.workspaceId)
        const lease = await hub.heartbeatLease(workspacePath, body)
        return { lease }
      },
    },
    {
      path: '/locks/release',
      methods: ['POST'],
      requestBody: 'buffered',
      label: 'phytory work lease release',
      async handle({ readBody }) {
        const body = await readBody()
        const { workspacePath } = hub.resolveHttpWorkspace(body.workspaceId)
        return hub.releaseLease(workspacePath, body)
      },
    },
    {
      path: '/locks/reclaim',
      methods: ['POST'],
      requestBody: 'buffered',
      label: 'phytory work lease reclaim',
      async handle({ readBody }) {
        const body = await readBody()
        const { workspacePath } = hub.resolveHttpWorkspace(body.workspaceId)
        return hub.reclaimLeases(workspacePath)
      },
    },
  ]
}

function buildPhytoryWorkTransportOptions(ctx, config = {}) {
  const { hub } = resolvePhytoryWorkspaceHub(ctx, config)
  const hasExplicitHub = Boolean(config?.hub || config?.phytoryHub)
  const workflowHooks = config.workflowHooks ?? config.domainRuntime?.workflowHooks ?? null
  const routes = buildPhytoryWorkRoutes({ hub, config, workflowHooks })
  return {
    hub,
    hasExplicitHub,
    options: {
      basePath: PHYTORY_WORK_BASE_PATH,
      routes,
      mountPrefix: config.mountPrefix,
      trustedHosts: config.trustedHosts,
      notFoundMessage: '未找到对应的工作项接口',
      onUnexpectedError: () => ({ status: 500, body: { error: '本地工作项真源服务处理失败' } }),
      webServerLabel: 'phytory markdown truth store and recursive watcher',
    },
  }
}

export function createPhytoryWorkHandler(ctx, config = {}) {
  const { hub, hasExplicitHub, options } = buildPhytoryWorkTransportOptions(ctx, config)
  const { nodeHandler, fetchHandler } = createDualTransportHandlers(options)
  const dispose = async () => {
    if (!hasExplicitHub) {
      await hub.dispose()
    }
  }
  return { handler: nodeHandler, fetchHandler, hub, dispose }
}

export function registerPhytoryWork(ctx, config = {}) {
  const { hub, hasExplicitHub, options } = buildPhytoryWorkTransportOptions(ctx, config)
  const mounted = hub.mountRouteModule({
    ...options,
    extraDisposers: hasExplicitHub ? [] : [() => { void hub.dispose() }],
  })
  return mounted.dispose
}
