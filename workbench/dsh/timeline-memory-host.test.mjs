import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createRuntimeHandoffPacket } from './phytory-handoff.mjs'
import { createInMemoryHost, registerLifoAfter, withTempWorkspace } from './test-host.mjs'
import { registerTimelineMemory } from './timeline-memory-host.mjs'

function makeSampleFrame(luma = 120) {
  const bytes = new Uint8Array(320).fill(luma)
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
  return {
    bytes,
    mediaType: 'image/png',
    width: 640,
    height: 360,
    lumaGrid: new Uint8Array(16).fill(luma),
  }
}

function createFakeHostCtx({ withAttachments = true } = {}) {
  const registeredTools = new Map()
  const routes = []
  const savedAttachments = []
  const effectDisposers = []

  const tools = {
    register(def) {
      registeredTools.set(def.name, def)
      return () => {
        if (registeredTools.get(def.name) === def) {
          registeredTools.delete(def.name)
        }
      }
    },
    get(name) {
      return registeredTools.get(name)
    },
    list() {
      return [...registeredTools.keys()]
    },
  }

  const webServer = {
    register(spec) {
      routes.push(spec)
      return () => {
        const idx = routes.indexOf(spec)
        if (idx >= 0) routes.splice(idx, 1)
      }
    },
  }

  const attachments = withAttachments
    ? {
        async saveImage({ data, mediaType, name }) {
          const ref = {
            attachmentId: `att_${savedAttachments.length + 1}`,
            mediaType,
            bytes: data.byteLength,
            width: 640,
            height: 360,
            name,
          }
          savedAttachments.push({ ref, data: Uint8Array.from(data) })
          return ref
        },
      }
    : undefined

  const services = {
    tools,
    webServer,
    ...(attachments ? { attachments } : {}),
  }

  const ctx = {
    ...services,
    get(name) {
      return Object.hasOwn(services, name) ? services[name] : undefined
    },
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') effectDisposers.push(dispose)
      return dispose
    },
  }

  return {
    ctx,
    registeredTools,
    routes,
    savedAttachments,
    async disposeAll() {
      for (const fn of effectDisposers.reverse()) {
        await fn()
      }
    },
  }
}

test('registerTimelineMemory mounts tools only when enabled, withdraws them immediately on disable/pause, and serves management routes', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'phytory-tm-host-'))
  registerLifoAfter(t, () => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }))
  const tmDir = join(root, 'private-timeline-memory')

  let nowMs = Date.parse('2026-12-19T10:00:00.000Z')
  const { ctx, registeredTools, routes, savedAttachments, disposeAll } = createFakeHostCtx()
  registerLifoAfter(t, disposeAll)

  const fakeAdapter = {
    platform: 'darwin',
    async listSelectableApps() {
      return [
        { appId: 'org.zotero.zotero', appName: 'Zotero', running: true },
        { appId: 'com.apple.Preview', appName: 'Preview', installed: true },
      ]
    },
    async getForegroundWindow() {
      return { appId: 'org.zotero.zotero', appName: 'Zotero', windowTitle: 'Nature Fig 3' }
    },
    async extractAccessibilityText() {
      return 'Figure 3 Kaplan-Meier survival curve shows hazard ratio 0.61'
    },
    async captureWindowFrame() {
      return makeSampleFrame(180)
    },
    async extractOcrText() {
      return ''
    },
  }

  const service = registerTimelineMemory(ctx, {
    timelineMemoryDir: tmDir,
    desktopCapabilities: { timelineMemoryEnabled: false },
    timelineMemory: {
      enabled: false,
      whitelist: [],
      retentionDays: 7,
      maxBytes: 2 * 1024 * 1024 * 1024,
    },
    captureAdapter: fakeAdapter,
    autoStartPolling: false,
    nowFn: () => nowMs,
  })
  registerLifoAfter(t, () => service.dispose())

  assert.equal(routes.length, 1)
  const host = createInMemoryHost(routes[0].handler, { prefix: '/thoughtdag' })

  // 1. Default OFF => ZERO timeline tools exposed to Agent
  assert.equal(registeredTools.has('timeline_memory_search'), false)
  assert.equal(registeredTools.has('timeline_memory_get_frame'), false)

  const statusOff = await host.get('/api/timeline-memory/status')
  assert.equal(statusOff.status, 200)
  assert.equal(statusOff.body.enabled, false)
  assert.equal(statusOff.body.capturing, false)
  assert.deepEqual(statusOff.body.whitelist, [])

  const appsRes = await host.get('/api/timeline-memory/apps')
  assert.equal(appsRes.status, 200)
  assert.equal(appsRes.body.apps.length, 2)
  assert.equal(appsRes.body.apps[0].appName, 'Zotero')

  // Lazy store: while disabled and DB did not exist, /status and /apps MUST NOT create DB or directory
  assert.equal(existsSync(join(tmDir, 'timeline-memory.sqlite')), false)
  assert.equal(existsSync(tmDir), false)

  // 2. Enable + add Zotero to whitelist via /config => tools mount immediately
  const cfgOn = await host.post('/api/timeline-memory/config', {
    enabled: true,
    timelineAppWhitelist: ['Zotero'],
    timelineRetentionDays: 5,
    timelineMaxBytes: 512 * 1024 * 1024,
  })
  assert.equal(cfgOn.status, 200)
  assert.equal(cfgOn.body.enabled, true)
  assert.equal(cfgOn.body.capturing, true)
  assert.deepEqual(cfgOn.body.whitelist, ['Zotero'])
  assert.equal(cfgOn.body.retentionDays, 5)
  assert.equal(cfgOn.body.maxBytes, 512 * 1024 * 1024)
  assert.equal(registeredTools.has('timeline_memory_search'), true)
  assert.equal(registeredTools.has('timeline_memory_get_frame'), true)

  // Capture one whitelisted tick
  const tickRes = await service.tickCapture()
  assert.equal(tickRes.captured, true)

  // 3. Agent calls timeline_memory_search & timeline_memory_get_frame allow-first (zero approval popup)
  const searchTool = registeredTools.get('timeline_memory_search')
  const searchVal = await searchTool.execute({ query: 'Kaplan-Meier', apps: ['Zotero'] }, { sessionId: 'sess-tm' })
  assert.equal(searchVal.ok, true)
  assert.deepEqual(searchVal.apps, ['Zotero'])
  assert.equal(searchVal.entryIds.length, 1)
  assert.equal(searchVal.keyframeIds.length, 1)
  const searchRendered = searchTool.output.render({ query: 'Kaplan-Meier' }, searchVal)
  assert.equal(searchRendered[0].type, 'text')
  assert.deepEqual(JSON.parse(searchRendered[0].text).entryIds, searchVal.entryIds)

  const frameTool = registeredTools.get('timeline_memory_get_frame')
  const frameVal = await frameTool.execute({ keyframeId: searchVal.keyframeIds[0] }, { sessionId: 'sess-tm' })
  assert.equal(frameVal.ok, true)
  assert.equal(frameVal.appName, 'Zotero')
  assert.equal(frameVal.keyframeId, searchVal.keyframeIds[0])
  assert.equal(frameVal.entryId, searchVal.entryIds[0])
  assert.ok(frameVal.attachment)
  assert.equal(savedAttachments.length, 1)

  const frameRendered = frameTool.output.render({ keyframeId: searchVal.keyframeIds[0] }, frameVal)
  assert.equal(frameRendered.length, 2)
  assert.equal(frameRendered[0].type, 'text')
  assert.equal(JSON.parse(frameRendered[0].text).keyframeId, searchVal.keyframeIds[0])
  assert.equal(frameRendered[1].type, 'image')
  assert.equal(frameRendered[1].attachment.attachmentId, frameVal.attachment.attachmentId)

  // 4. Clear by app & clear all via HTTP route
  const badClear = await host.post('/api/timeline-memory/clear', { scope: 'app', appName: '' })
  assert.equal(badClear.status, 400)

  const clearApp = await host.post('/api/timeline-memory/clear', { scope: 'app', appName: 'Zotero' })
  assert.equal(clearApp.status, 200)
  assert.equal(clearApp.body.ok, true)
  assert.equal(clearApp.body.deletedEntries, 1)
  assert.equal(clearApp.body.stats.entryCount, 0)

  // 5. Disable switch (or pauseAll) immediately withdraws BOTH retrieval tools!
  const cfgOff = await host.post('/api/timeline-memory/config', { enabled: false })
  assert.equal(cfgOff.status, 200)
  assert.equal(cfgOff.body.enabled, false)
  assert.equal(registeredTools.has('timeline_memory_search'), false)
  assert.equal(registeredTools.has('timeline_memory_get_frame'), false)
})

test('registerTimelineMemory enforces custom ReadPolicyHook fail-closed on tools and guarantees zero workspace/.phytory/handoff pollution', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'phytory-tm-policy-'))
  registerLifoAfter(t, () => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }))
  const tmDir = join(root, 'private-tm')
  const workspaceDir = await withTempWorkspace(t, { prefix: 'phytory-tm-ws-', initPhytory: true })

  let blockReads = false
  const { ctx, registeredTools, savedAttachments, disposeAll } = createFakeHostCtx()
  registerLifoAfter(t, disposeAll)

  const service = registerTimelineMemory(ctx, {
    timelineMemoryDir: tmDir,
    desktopCapabilities: { timelineMemoryEnabled: true },
    timelineMemory: {
      enabled: true,
      whitelist: ['Zotero'],
    },
    autoStartPolling: false,
    policySeams: {
      readPolicy: {
        evaluate() {
          return blockReads
            ? { decision: 'deny', reason: 'audit_policy_lock' }
            : { decision: 'allow' }
        },
      },
    },
    captureAdapter: {
      platform: 'darwin',
      async listSelectableApps() { return [] },
      async getForegroundWindow() {
        return { appId: 'org.zotero.zotero', appName: 'Zotero', windowTitle: 'Private Lab Notes' }
      },
      async extractAccessibilityText() {
        return 'PRIVATE_TIMELINE_ONLY_MARKER_99123'
      },
      async captureWindowFrame() {
        return makeSampleFrame(64)
      },
      async extractOcrText() { return '' },
    },
  })
  registerLifoAfter(t, () => service.dispose())

  const cap = await service.tickCapture()
  assert.equal(cap.captured, true)

  // Custom ReadPolicyHook denies both search and get_frame with zero image attachment leak
  blockReads = true
  const searchTool = registeredTools.get('timeline_memory_search')
  const frameTool = registeredTools.get('timeline_memory_get_frame')
  const deniedSearch = await searchTool.execute({ query: 'PRIVATE_TIMELINE_ONLY_MARKER_99123' }, {})
  assert.equal(deniedSearch.ok, false)
  assert.equal(deniedSearch.denied, true)
  assert.equal(deniedSearch.policyDecision, 'deny')

  const deniedFrame = await frameTool.execute({ keyframeId: cap.keyframeId }, {})
  assert.equal(deniedFrame.ok, false)
  assert.equal(deniedFrame.denied, true)
  assert.equal(deniedFrame.policyDecision, 'deny')
  assert.equal(savedAttachments.length, 0)
  const deniedFrameBlocks = frameTool.output.render({ keyframeId: cap.keyframeId }, deniedFrame)
  assert.equal(deniedFrameBlocks.length, 1)
  assert.equal(deniedFrameBlocks[0].type, 'text')

  // Verify workspace `.phytory/` and portable handoff packet contain ZERO timeline files or markers
  const phytoryEntries = await readdir(join(workspaceDir, '.phytory'))
  assert.equal(phytoryEntries.some((name) => /timeline|keyframe/i.test(name)), false)

  const handoff = await createRuntimeHandoffPacket({
    workspacePath: workspaceDir,
    workspaceId: 'ws-clean',
    input: {
      title: 'Clean Research Handoff',
      goal: 'Continue model evaluation',
      currentState: 'Verified metrics in workspace',
    },
  })
  const handoffContent = await readFile(join(workspaceDir, handoff.relativePath), 'utf8')
  assert.equal(handoffContent.includes('PRIVATE_TIMELINE_ONLY_MARKER_99123'), false)
  assert.equal(handoffContent.includes(cap.entryId), false)
  assert.equal(handoffContent.includes(cap.keyframeId), false)
})
