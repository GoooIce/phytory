/**
 * Host `dsh` Tools & Dual-Transport Management Routes for Desktop Timeline Memory
 * (ADR-0040 §3 / ADR-0041).
 *
 * Mounts:
 *   - Allow-first read-only Agent tools (`timeline_memory_search`, `timeline_memory_get_frame`)
 *     dynamically ONLY while Desktop Timeline Memory is enabled & unpaused; immediately
 *     withdrawn via disposers the moment the capability is turned off or paused.
 *   - Dual-transport HTTP management routes at `/thoughtdag/api/timeline-memory/*`
 *     (`GET /status`, `GET /apps`, `POST /config`, `POST /clear`) for the Settings UI
 *     and Electron main hot-sync.
 */
import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { sanitizeDesktopCapabilitiesPatch } from '../../packages/workbench-protocols/src/desktop-ipc-contract.mjs'
import { createLocalDataPolicySeams } from '../../packages/workbench-protocols/src/local-data-policy-seams.mjs'
import {
  DEFAULT_TIMELINE_MAX_BYTES,
  DEFAULT_TIMELINE_RETENTION_DAYS,
  TIMELINE_MEMORY_GET_FRAME_TOOL_NAME,
  TIMELINE_MEMORY_ROUTE_BASE,
  TIMELINE_MEMORY_SEARCH_TOOL_NAME,
  isValidTimelineSafeId,
  normalizeTimelineClearRequest,
} from '../../packages/workbench-protocols/src/timeline-memory-contract.mjs'
import {
  failHostRoute as fail,
  mountDualTransportRoutes,
  safeService,
} from './host-utils.mjs'
import {
  createPlatformTimelineCaptureAdapter,
  createTimelineMemoryCaptureScheduler,
} from './timeline-memory-capture.mjs'
import { createTimelineMemoryStore } from './timeline-memory-store.mjs'

const DEFAULT_QUOTA_SWEEP_INTERVAL_MS = 10 * 60 * 1000

function buildEmptyStats(retentionDays, maxBytes) {
  return {
    entryCount: 0,
    keyframeCount: 0,
    dbBytes: 0,
    keyframeBytes: 0,
    totalBytes: 0,
    retentionDays,
    maxBytes,
    oldestCapturedAt: null,
    newestCapturedAt: null,
    apps: [],
  }
}

export function buildTimelineMemorySearchTool(controller) {
  return {
    name: TIMELINE_MEMORY_SEARCH_TOOL_NAME,
    description: [
      'Search the user\'s opt-in, application-whitelisted Desktop Timeline Memory full-text index',
      '(strictly read-only, stored outside workspaces). Filter by keyword `query`, application name(s) `apps`/`appName`,',
      'or ISO time bounds `startTime`/`endTime`. Returns bounded snippets, matched entry IDs (`[TM:<id>]`), and',
      'associated sparse keyframe IDs (`[KF:<keyframeId>]`) that can be inspected via `timeline_memory_get_frame`',
      'and cited inline for deterministic Tool-Read Receipt verification.',
    ].join(' '),
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Optional full-text keywords or Chinese/English phrase to search in window titles and extracted text.',
        },
        appName: {
          type: 'string',
          description: 'Optional single whitelisted application name or bundle/process ID filter.',
        },
        apps: {
          type: 'array',
          description: 'Optional list of whitelisted application names or IDs to filter.',
          items: { type: 'string' },
        },
        startTime: {
          type: 'string',
          description: 'Optional inclusive ISO-8601 start timestamp (e.g. "2026-12-19T10:00:00Z").',
        },
        endTime: {
          type: 'string',
          description: 'Optional inclusive ISO-8601 end timestamp.',
        },
        limit: {
          type: 'integer',
          description: 'Maximum matched entries to return (default 15, max 50).',
        },
      },
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const store = await controller.ensureStore()
      if (!store) {
        return { ok: false, error: 'Desktop Timeline Memory storage is not configured' }
      }
      const sessionId = exec?.agent?.session?.id ?? exec?.sessionId
      return store.search(args ?? {}, {
        tool: TIMELINE_MEMORY_SEARCH_TOOL_NAME,
        ...(sessionId ? { sessionId } : {}),
      })
    },
  }
}

export function buildTimelineMemoryGetFrameTool(controller, ctx) {
  return {
    name: TIMELINE_MEMORY_GET_FRAME_TOOL_NAME,
    description: [
      'Read a specific sparse keyframe thumbnail from Desktop Timeline Memory by `keyframeId`',
      '(returned by `timeline_memory_search`) for visual inspection. Strictly read-only and allow-first',
      'with deterministic Tool-Read Receipt metadata (`[KF:<keyframeId>]`).',
    ].join(' '),
    parameters: {
      type: 'object',
      properties: {
        keyframeId: {
          type: 'string',
          description: 'Keyframe identifier returned by `timeline_memory_search`.',
        },
      },
      required: ['keyframeId'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => {
        if (!value || value.ok !== true) {
          return [{ type: 'text', text: JSON.stringify(value ?? { ok: false, error: 'frame_read_failed' }) }]
        }
        const { attachment, ...receiptEnvelope } = value
        const blocks = [{ type: 'text', text: JSON.stringify(receiptEnvelope) }]
        if (attachment && typeof attachment === 'object') {
          blocks.push({ type: 'image', attachment })
        }
        return blocks
      },
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const keyframeId = typeof args?.keyframeId === 'string' ? args.keyframeId.trim() : ''
      if (!isValidTimelineSafeId(keyframeId)) {
        return { ok: false, error: 'Invalid keyframeId' }
      }
      const store = await controller.ensureStore()
      if (!store) {
        return { ok: false, error: 'Desktop Timeline Memory storage is not configured' }
      }
      const sessionId = exec?.agent?.session?.id ?? exec?.sessionId
      const res = await store.getKeyframe(keyframeId, {
        tool: TIMELINE_MEMORY_GET_FRAME_TOOL_NAME,
        ...(sessionId ? { sessionId } : {}),
      })
      if (!res.ok) {
        return {
          ok: false,
          ...(res.denied ? { denied: true, policyDecision: res.policyDecision } : {}),
          keyframeId,
          error: res.error ?? 'Failed to read keyframe',
        }
      }

      const attachments = safeService(ctx, 'attachments')
      let attachmentRef = null
      if (attachments && typeof attachments.saveImage === 'function') {
        try {
          attachmentRef = await attachments.saveImage({
            data: res.data,
            mediaType: res.mediaType,
            name: `${res.keyframeId}.img`,
          })
        } catch {
          attachmentRef = null
        }
      }

      return {
        ok: true,
        entryId: res.entryId,
        keyframeId: res.keyframeId,
        citation: `[TM:${res.entryId}]`,
        keyframeCitation: `[KF:${res.keyframeId}]`,
        appName: res.appName,
        appId: res.appId,
        windowTitle: res.windowTitle,
        capturedAt: res.capturedAt,
        mediaType: res.mediaType,
        width: res.width,
        height: res.height,
        bytes: res.bytes,
        ...(attachmentRef
          ? { attachment: attachmentRef }
          : { imageBase64: Buffer.from(res.data).toString('base64') }),
      }
    },
  }
}

export function createTimelineMemoryHostService(ctx, config = {}) {
  const safeMode = Boolean(config?.safeMode)
  const timelineMemoryDir = typeof config?.timelineMemoryDir === 'string' && config.timelineMemoryDir.trim()
    ? config.timelineMemoryDir.trim()
    : null
  const nowFn = typeof config?.nowFn === 'function' ? config.nowFn : () => Date.now()
  const autoStartPolling = config?.autoStartPolling !== false
  const quotaSweepIntervalMs = Number.isFinite(config?.quotaSweepIntervalMs) && config.quotaSweepIntervalMs >= 1000
    ? Math.trunc(config.quotaSweepIntervalMs)
    : DEFAULT_QUOTA_SWEEP_INTERVAL_MS

  const seams = createLocalDataPolicySeams(config?.policySeams ?? {})
  const adapter = config?.captureAdapter ?? createPlatformTimelineCaptureAdapter()

  const initialTimelineCfg = config?.timelineMemory ?? {}
  const initialSanitized = sanitizeDesktopCapabilitiesPatch({
    timelineAppWhitelist: initialTimelineCfg.whitelist ?? [],
    timelineRetentionDays: initialTimelineCfg.retentionDays ?? DEFAULT_TIMELINE_RETENTION_DAYS,
    timelineMaxBytes: initialTimelineCfg.maxBytes ?? DEFAULT_TIMELINE_MAX_BYTES,
  })

  let enabled = !safeMode && Boolean(
    initialTimelineCfg.enabled ?? config?.desktopCapabilities?.timelineMemoryEnabled ?? false,
  )
  let paused = false
  let whitelist = [...(initialSanitized.timelineAppWhitelist ?? [])]
  let retentionDays = initialSanitized.timelineRetentionDays ?? DEFAULT_TIMELINE_RETENTION_DAYS
  let maxBytes = initialSanitized.timelineMaxBytes ?? DEFAULT_TIMELINE_MAX_BYTES

  let storePromise = null
  let storeInstance = null
  let scheduler = null
  let quotaTimer = null
  let toolDisposers = []
  let disposed = false

  async function hasExistingDbFile() {
    if (!timelineMemoryDir) return false
    try {
      const st = await lstat(join(timelineMemoryDir, 'timeline-memory.sqlite'))
      return st.isFile() && !st.isSymbolicLink()
    } catch {
      return false
    }
  }

  function startQuotaTimerIfNeeded() {
    if (!autoStartPolling || !enabled || paused || safeMode || disposed || !storeInstance || quotaTimer) return
    quotaTimer = setInterval(() => {
      if (storeInstance && !disposed) {
        void storeInstance.enforceQuota().catch(() => {})
      }
    }, quotaSweepIntervalMs)
    quotaTimer.unref?.()
  }

  function stopQuotaTimer() {
    if (!quotaTimer) return
    clearInterval(quotaTimer)
    quotaTimer = null
  }

  async function ensureStore() {
    if (disposed || !timelineMemoryDir) return null
    if (storeInstance) return storeInstance
    if (!storePromise) {
      storePromise = createTimelineMemoryStore({
        timelineMemoryDir,
        retentionDays,
        maxBytes,
        nowFn,
        storageCodec: seams.storageCodec,
        captureFilter: seams.captureFilter,
        readPolicy: seams.readPolicy,
      }).then((created) => {
        if (disposed) {
          void created.close()
          return null
        }
        storeInstance = created
        scheduler = createTimelineMemoryCaptureScheduler({
          store: created,
          adapter,
          nowFn,
          enabled,
          paused,
          safeMode,
          whitelist,
        })
        if (autoStartPolling && enabled && !paused && !safeMode) {
          scheduler.start()
        }
        startQuotaTimerIfNeeded()
        return created
      }).catch((err) => {
        storePromise = null
        throw err
      })
    }
    return storePromise
  }

  function withdrawTools() {
    const active = toolDisposers
    toolDisposers = []
    for (const dispose of active.reverse()) {
      try {
        if (typeof dispose === 'function') dispose()
      } catch {
        /* ignore tool teardown errors */
      }
    }
  }

  function syncTools() {
    const shouldExpose = !disposed && !safeMode && enabled && !paused && Boolean(timelineMemoryDir)
    if (!shouldExpose) {
      withdrawTools()
      return
    }
    if (toolDisposers.length > 0) return
    const tools = safeService(ctx, 'tools')
    if (!tools || typeof tools.register !== 'function') return

    const controllerProxy = { ensureStore }
    const searchDef = buildTimelineMemorySearchTool(controllerProxy)
    const frameDef = buildTimelineMemoryGetFrameTool(controllerProxy, ctx)
    toolDisposers = [
      tools.register(searchDef),
      tools.register(frameDef),
    ]
  }

  async function getExistingStoreOrNull() {
    if (!timelineMemoryDir || disposed) return null
    if (storeInstance) return storeInstance
    if (!enabled && !(await hasExistingDbFile())) return null
    return ensureStore().catch(() => null)
  }

  async function getStatus() {
    const store = await getExistingStoreOrNull()
    const stats = store ? await store.getStats() : buildEmptyStats(retentionDays, maxBytes)
    return {
      enabled: Boolean(enabled && !safeMode),
      paused: Boolean(paused),
      safeMode,
      capturing: Boolean(enabled && !paused && !safeMode && whitelist.length > 0 && timelineMemoryDir),
      timelineMemoryDirConfigured: Boolean(timelineMemoryDir),
      platform: adapter?.platform ?? process.platform,
      whitelist: [...whitelist],
      retentionDays,
      maxBytes,
      stats,
    }
  }

  async function listSelectableApps() {
    const [detected, store] = await Promise.all([
      Promise.resolve(adapter?.listSelectableApps?.()).catch(() => []),
      getExistingStoreOrNull(),
    ])
    const stats = store ? await store.getStats() : null
    const byKey = new Map()
    const upsert = (entry) => {
      const appName = typeof entry?.appName === 'string' ? entry.appName.trim() : ''
      if (!appName) return
      const key = appName.toLowerCase()
      const prev = byKey.get(key)
      byKey.set(key, {
        appId: prev?.appId || (typeof entry.appId === 'string' && entry.appId.trim() ? entry.appId.trim() : appName),
        appName: prev?.appName || appName,
        ...(prev?.running || entry.running ? { running: true } : {}),
        ...(prev?.installed || entry.installed ? { installed: true } : {}),
      })
    }
    for (const app of Array.isArray(detected) ? detected : []) upsert(app)
    for (const app of stats?.apps ?? []) upsert({ appId: app.appId, appName: app.appName })
    for (const name of whitelist) upsert({ appId: name, appName: name })
    return [...byKey.values()].sort((a, b) => {
      if (Boolean(b.running) !== Boolean(a.running)) return b.running ? 1 : -1
      return a.appName.localeCompare(b.appName)
    })
  }

  async function updateConfig(rawPatch = {}) {
    if (!rawPatch || typeof rawPatch !== 'object' || Array.isArray(rawPatch)) {
      fail(400, 'Timeline memory config payload must be an object')
    }
    if (typeof rawPatch.enabled === 'boolean') {
      enabled = !safeMode && rawPatch.enabled
      if (enabled && rawPatch.paused === undefined) {
        paused = false
      }
    }
    if (typeof rawPatch.paused === 'boolean') {
      paused = rawPatch.paused
    }
    const sanitized = sanitizeDesktopCapabilitiesPatch({
      ...(Object.hasOwn(rawPatch, 'timelineAppWhitelist') ? { timelineAppWhitelist: rawPatch.timelineAppWhitelist } : {}),
      ...(Object.hasOwn(rawPatch, 'whitelist') ? { timelineAppWhitelist: rawPatch.whitelist } : {}),
      ...(Object.hasOwn(rawPatch, 'timelineRetentionDays') ? { timelineRetentionDays: rawPatch.timelineRetentionDays } : {}),
      ...(Object.hasOwn(rawPatch, 'retentionDays') ? { timelineRetentionDays: rawPatch.retentionDays } : {}),
      ...(Object.hasOwn(rawPatch, 'timelineMaxBytes') ? { timelineMaxBytes: rawPatch.timelineMaxBytes } : {}),
      ...(Object.hasOwn(rawPatch, 'maxBytes') ? { timelineMaxBytes: rawPatch.maxBytes } : {}),
    })
    if (sanitized.timelineAppWhitelist !== undefined) {
      whitelist = [...sanitized.timelineAppWhitelist]
    }
    if (sanitized.timelineRetentionDays !== undefined) {
      retentionDays = sanitized.timelineRetentionDays
    }
    if (sanitized.timelineMaxBytes !== undefined) {
      maxBytes = sanitized.timelineMaxBytes
    }

    // Immediately mount or withdraw Agent retrieval tools on toggle/pause
    syncTools()

    const store = await getExistingStoreOrNull()
    if (store) {
      await store.updateRetentionConfig({ retentionDays, maxBytes })
    }
    if (scheduler) {
      scheduler.updateConfig({ enabled, paused, whitelist })
      if (autoStartPolling && enabled && !paused && !safeMode) {
        scheduler.start()
        startQuotaTimerIfNeeded()
      } else {
        scheduler.stop()
        stopQuotaTimer()
      }
    } else if (!enabled || paused || safeMode) {
      stopQuotaTimer()
    }

    return getStatus()
  }

  async function clear(rawRequest) {
    const parsed = normalizeTimelineClearRequest(rawRequest)
    if (!parsed.ok) {
      fail(400, parsed.error)
    }
    const store = storeInstance || (await hasExistingDbFile())
      ? (timelineMemoryDir ? await ensureStore() : null)
      : null
    if (!store) {
      return {
        ok: true,
        deletedEntries: 0,
        deletedKeyframes: 0,
        stats: buildEmptyStats(retentionDays, maxBytes),
      }
    }
    const req = parsed.value
    let res
    if (req.scope === 'all') {
      res = await store.clearAll()
    } else if (req.scope === 'app') {
      res = await store.deleteByApp(req.appName)
    } else {
      res = await store.deleteByTimeRange({
        startTimeMs: req.startTimeMs,
        endTimeMs: req.endTimeMs,
      })
    }
    scheduler?.clearBaselines()
    const stats = await store.getStats()
    return {
      ok: true,
      deletedEntries: res.deletedEntries,
      deletedKeyframes: res.deletedKeyframes,
      stats,
    }
  }

  async function tickCapture() {
    const store = await ensureStore()
    if (!store || !scheduler) {
      return { captured: false, reason: 'store_unavailable' }
    }
    return scheduler.tick()
  }

  async function dispose() {
    if (disposed) return
    disposed = true
    withdrawTools()
    stopQuotaTimer()
    scheduler?.stop()
    scheduler = null
    if (storeInstance) {
      const target = storeInstance
      storeInstance = null
      await target.close()
    } else if (storePromise) {
      const target = await storePromise.catch(() => null)
      storePromise = null
      if (target) await target.close()
    }
  }

  // Initial tool sync & optional eager store boot when already enabled
  syncTools()
  if (enabled && !paused && !safeMode && timelineMemoryDir) {
    void ensureStore().catch(() => {})
  }

  return {
    ensureStore,
    getStatus,
    listSelectableApps,
    updateConfig,
    clear,
    tickCapture,
    dispose,
  }
}

export function registerTimelineMemory(ctx, config = {}) {
  const service = createTimelineMemoryHostService(ctx, config)

  const routeDisposer = mountDualTransportRoutes(ctx, {
    basePath: TIMELINE_MEMORY_ROUTE_BASE,
    webServerLabel: 'workbench desktop timeline memory routes',
    mountPrefix: config?.mountPrefix,
    trustedHosts: config?.trustedHosts,
    routes: [
      {
        path: '/status',
        methods: ['GET'],
        handle: () => service.getStatus(),
      },
      {
        path: '/apps',
        methods: ['GET'],
        handle: async () => ({ apps: await service.listSelectableApps() }),
      },
      {
        path: '/config',
        methods: ['POST'],
        handle: async ({ readBody }) => service.updateConfig(await readBody()),
      },
      {
        path: '/clear',
        methods: ['POST'],
        handle: async ({ readBody }) => service.clear(await readBody()),
      },
    ],
  })

  if (typeof ctx?.effect === 'function') {
    ctx.effect(() => () => {
      if (typeof routeDisposer === 'function') routeDisposer()
      void service.dispose()
    }, 'workbench desktop timeline memory')
  }

  return {
    ...service,
    async dispose() {
      if (typeof routeDisposer === 'function') routeDisposer()
      await service.dispose()
    },
  }
}
