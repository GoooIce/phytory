import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { registerLifoAfter } from './test-host.mjs'
import {
  createMacOsTimelineCaptureAdapter,
  createPlatformTimelineCaptureAdapter,
  createTimelineMemoryCaptureScheduler,
  createWindowsTimelineCaptureAdapter,
} from './timeline-memory-capture.mjs'
import { createTimelineMemoryStore } from './timeline-memory-store.mjs'

function makeFrame(lumaValue, size = 256) {
  const bytes = new Uint8Array(size).fill(lumaValue & 0xff)
  // Valid PNG header so image sniffers recognize it
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
  return {
    bytes,
    mediaType: 'image/png',
    width: 640,
    height: 360,
    lumaGrid: new Uint8Array(16).fill(lumaValue & 0xff),
  }
}

async function createTempStore(t, nowFn) {
  const dir = await mkdtemp(join(tmpdir(), 'phytory-timeline-cap-'))
  registerLifoAfter(t, () => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }))
  const store = await createTimelineMemoryStore({
    timelineMemoryDir: join(dir, 'tm'),
    nowFn,
  })
  registerLifoAfter(t, () => store.close())
  return store
}

test('4-gate capture scheduler enforces enabled, unpaused, non-empty whitelist, and throttling with zero non-whitelisted reads', async (t) => {
  let nowMs = Date.parse('2026-12-19T10:00:00.000Z')
  const store = await createTempStore(t, () => nowMs)

  const calls = { fg: 0, ax: 0, frame: 0, ocr: 0 }
  let activeWindow = { appId: 'com.tinyspeck.slackmacgap', appName: 'Slack', windowTitle: 'General Chat' }
  const adapter = {
    platform: 'darwin',
    async listSelectableApps() {
      return [
        { appId: 'org.zotero.zotero', appName: 'Zotero', running: true },
        { appId: 'com.tinyspeck.slackmacgap', appName: 'Slack', running: true },
      ]
    },
    async getForegroundWindow() {
      calls.fg += 1
      return activeWindow
    },
    async extractAccessibilityText() {
      calls.ax += 1
      return 'Private Slack message that must NEVER be captured'
    },
    async captureWindowFrame() {
      calls.frame += 1
      return makeFrame(100)
    },
    async extractOcrText() {
      calls.ocr += 1
      return 'OCR text that must NEVER run'
    },
  }

  const scheduler = createTimelineMemoryCaptureScheduler({
    store,
    adapter,
    nowFn: () => nowMs,
    captureIntervalMs: 3000,
    enabled: false,
    whitelist: [],
  })

  // Gate 1: disabled => zero adapter calls
  assert.equal((await scheduler.tick()).reason, 'disabled')
  assert.deepEqual(calls, { fg: 0, ax: 0, frame: 0, ocr: 0 })

  // Gate 3a: enabled with default empty whitelist => zero adapter calls
  scheduler.updateConfig({ enabled: true, whitelist: [] })
  assert.equal((await scheduler.tick()).reason, 'empty_whitelist')
  assert.deepEqual(calls, { fg: 0, ax: 0, frame: 0, ocr: 0 })

  // Gate 2: paused => zero adapter calls even with whitelist populated
  scheduler.updateConfig({ enabled: true, paused: true, whitelist: ['Zotero'] })
  assert.equal((await scheduler.tick()).reason, 'paused')
  assert.deepEqual(calls, { fg: 0, ax: 0, frame: 0, ocr: 0 })

  // Gate 3b: foreground app NOT in whitelist => zero AX, zero frame, zero OCR, zero DB writes
  scheduler.updateConfig({ paused: false })
  const skippedNonWl = await scheduler.tick()
  assert.equal(skippedNonWl.captured, false)
  assert.equal(skippedNonWl.reason, 'not_whitelisted')
  assert.deepEqual(calls, { fg: 1, ax: 0, frame: 0, ocr: 0 })
  assert.equal((await store.getStats()).entryCount, 0)

  // Gate 4: throttling prevents immediate back-to-back foreground polling within interval
  nowMs += 1000
  const throttled = await scheduler.tick()
  assert.equal(throttled.captured, false)
  assert.equal(throttled.reason, 'throttled')
  assert.equal(calls.fg, 1)

  // Advance past interval + switch to whitelisted app => captured cleanly
  nowMs += 3000
  activeWindow = { appId: 'org.zotero.zotero', appName: 'Zotero', windowTitle: 'Paper Reading' }
  const ok = await scheduler.tick()
  assert.equal(ok.captured, true)
  assert.equal((await store.getStats()).entryCount, 1)
})

test('capture scheduler uses AX tree first, falls back to native offline OCR when AX is empty, and deduplicates low-diff keyframes', async (t) => {
  let nowMs = Date.parse('2026-12-19T11:00:00.000Z')
  const store = await createTempStore(t, () => nowMs)

  let axText = 'Sufficient readable AX tree text describing Table 2 IC50 measurements'
  let ocrText = 'OCR fallback text: Figure 4 dose-response plot axis 0-100 uM'
  let currentFrame = makeFrame(30)
  const calls = { ax: 0, frame: 0, ocr: 0 }

  const adapter = {
    platform: 'darwin',
    async listSelectableApps() {
      return [{ appId: 'org.zotero.zotero', appName: 'Zotero', running: true }]
    },
    async getForegroundWindow() {
      return { appId: 'org.zotero.zotero', appName: 'Zotero', windowTitle: 'Figure Viewer' }
    },
    async extractAccessibilityText() {
      calls.ax += 1
      return axText
    },
    async captureWindowFrame() {
      calls.frame += 1
      return currentFrame
    },
    async extractOcrText() {
      calls.ocr += 1
      return ocrText
    },
  }

  const scheduler = createTimelineMemoryCaptureScheduler({
    store,
    adapter,
    nowFn: () => nowMs,
    captureIntervalMs: 1000,
    frameDiffThreshold: 0.08,
    enabled: true,
    whitelist: ['Zotero'],
  })

  // 1. AX tree yields rich text => OCR skipped, first frame saved as sparse keyframe
  const r1 = await scheduler.tick()
  assert.equal(r1.captured, true)
  assert.equal(r1.textSource, 'ax')
  assert.ok(r1.keyframeId, 'first frame must be saved')
  assert.equal(calls.ax, 1)
  assert.equal(calls.ocr, 0, 'OCR must NOT run when AX text is rich')

  // 2. Identical text & near-identical frame (diff < threshold) => skipped as unchanged, no duplicate keyframe
  nowMs += 2000
  currentFrame = makeFrame(32) // 2/255 = 0.0078 < 0.08
  const r2 = await scheduler.tick()
  assert.equal(r2.captured, false)
  assert.equal(r2.reason, 'unchanged')
  assert.equal((await store.getStats()).keyframeCount, 1)

  // 3. New AX text with sub-threshold visual change => stores text entry WITHOUT duplicating keyframe
  nowMs += 2000
  axText = 'Updated AX text after scrolling paragraph without major visual shift'
  currentFrame = makeFrame(34) // diff from baseline 30 is 4/255 = 0.0156 < 0.08
  const r3 = await scheduler.tick()
  assert.equal(r3.captured, true)
  assert.equal(r3.textSource, 'ax')
  assert.equal(r3.keyframeId, undefined, 'low-diff frame must NOT duplicate keyframe')
  assert.equal((await store.getStats()).keyframeCount, 1)

  // 4. Empty AX tree + significant visual change (diff >= 0.08) => falls back to native OCR AND saves new keyframe
  nowMs += 2000
  axText = ''
  currentFrame = makeFrame(210) // diff from baseline 30 is 180/255 = 0.706 >= 0.08
  const r4 = await scheduler.tick()
  assert.equal(r4.captured, true)
  assert.equal(r4.textSource, 'ocr')
  assert.ok(r4.keyframeId, 'visually changed frame must save new sparse keyframe')
  assert.equal(calls.ocr, 1)
  assert.equal((await store.getStats()).keyframeCount, 2)

  const ocrSearch = await store.search({ query: 'dose-response' })
  assert.deepEqual(ocrSearch.entryIds, [r4.entryId])
  assert.deepEqual(ocrSearch.keyframeIds, [r4.keyframeId])
})

test('macOS (AX + Vision) and Windows (UIA + Windows.Media.Ocr) capture adapters expose identical contracts without extra binaries', async () => {
  const macCalls = []
  const macAdapter = createMacOsTimelineCaptureAdapter({
    readdirFn: async () => [{ name: 'Preview.app' }],
    execFileFn: async (bin, args) => {
      macCalls.push({ bin, args })
      const script = args.join(' ')
      if (script.includes('runningApplications')) {
        return { stdout: JSON.stringify([{ appId: 'org.zotero.zotero', appName: 'Zotero', running: true }]) }
      }
      if (script.includes('frontmostApplication')) {
        return { stdout: JSON.stringify({ appId: 'org.zotero.zotero', appName: 'Zotero', windowTitle: 'Zotero Library', windowId: 42 }) }
      }
      if (script.includes('AXStaticText')) {
        return { stdout: 'Extracted AX tree content' }
      }
      if (script.includes('VNRecognizeTextRequest')) {
        return { stdout: 'Vision OCR recognized line' }
      }
      return { stdout: '' }
    },
  })

  assert.equal(macAdapter.platform, 'darwin')
  const macApps = await macAdapter.listSelectableApps()
  assert.deepEqual(macApps, [
    { appId: 'org.zotero.zotero', appName: 'Zotero', running: true },
    { appId: 'Preview', appName: 'Preview', installed: true },
  ])
  const macFg = await macAdapter.getForegroundWindow()
  assert.equal(macFg.appName, 'Zotero')
  assert.equal(await macAdapter.extractAccessibilityText(macFg), 'Extracted AX tree content')
  assert.equal(await macAdapter.extractOcrText(makeFrame(128), macFg), 'Vision OCR recognized line')
  assert.ok(macCalls.every((c) => c.bin === '/usr/bin/osascript'))

  const winCalls = []
  const winAdapter = createWindowsTimelineCaptureAdapter({
    execFileFn: async (bin, args) => {
      winCalls.push({ bin, args })
      const script = args.join(' ')
      if (script.includes('GetForegroundWindow')) {
        return { stdout: JSON.stringify({ appId: 'zotero.exe', appName: 'Zotero', windowTitle: 'Zotero Windows', pid: 1234 }) }
      }
      if (script.includes('Get-Process')) {
        return { stdout: JSON.stringify([{ appId: 'zotero.exe', appName: 'Zotero', running: true }]) }
      }
      if (script.includes('System.Windows.Automation')) {
        return { stdout: 'Extracted UIA tree content' }
      }
      if (script.includes('Windows.Media.Ocr')) {
        return { stdout: 'WinRT OCR recognized line' }
      }
      return { stdout: '' }
    },
  })

  assert.equal(winAdapter.platform, 'win32')
  const winApps = await winAdapter.listSelectableApps()
  assert.deepEqual(winApps, [{ appId: 'zotero.exe', appName: 'Zotero', running: true }])
  const winFg = await winAdapter.getForegroundWindow()
  assert.equal(winFg.appName, 'Zotero')
  assert.equal(await winAdapter.extractAccessibilityText(winFg), 'Extracted UIA tree content')
  assert.equal(await winAdapter.extractOcrText(makeFrame(128), winFg), 'WinRT OCR recognized line')
  assert.ok(winCalls.every((c) => c.bin === 'powershell.exe'))

  // Unsupported platform factory returns fail-closed noop adapter
  const linuxAdapter = createPlatformTimelineCaptureAdapter({ platform: 'linux' })
  assert.equal(linuxAdapter.platform, 'linux')
  assert.deepEqual(await linuxAdapter.listSelectableApps(), [])
  assert.equal(await linuxAdapter.getForegroundWindow(), null)
})

function makeMinimalJpeg(width, height) {
  // Valid JPEG SOI + SOF0 header with exact width/height + EOI
  return Buffer.from([
    0xff, 0xd8,
    0xff, 0xc0, 0x00, 0x11, 0x08,
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    0x03, 0x01, 0x11, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01,
    0xff, 0xd9,
  ])
}

test('window-scoped frame capture forbids full-screen fallback on macOS/Windows and parses real image dimensions instead of fabricating 16:9', async () => {
  // macOS: requires CGWindowListCopyWindowInfo in foreground probe & -l <windowId> in screencapture
  const macCalls = []
  const macAdapter = createMacOsTimelineCaptureAdapter({
    execFileFn: async (bin, args) => {
      macCalls.push({ bin, args })
      if (bin === '/usr/bin/osascript' && args.join(' ').includes('frontmostApplication')) {
        assert.match(args.join(' '), /CGWindowListCopyWindowInfo/)
        assert.match(args.join(' '), /kCGWindowNumber/)
        return { stdout: JSON.stringify({ appId: 'org.zotero.zotero', appName: 'Zotero', windowTitle: 'Paper', pid: 42, windowId: 777 }) }
      }
      if (bin === '/usr/sbin/screencapture') {
        const outPath = args[args.length - 1]
        await writeFile(outPath, makeMinimalJpeg(800, 600))
        return { stdout: '' }
      }
      return { stdout: '' }
    },
  })

  const macFg = await macAdapter.getForegroundWindow()
  assert.equal(macFg.windowId, 777)

  // Missing windowId MUST skip frame capture (never run full-screen screencapture)
  const skippedNoWid = await macAdapter.captureWindowFrame({ appId: 'org.zotero.zotero', appName: 'Zotero' })
  assert.equal(skippedNoWid, null)
  assert.equal(macCalls.some((c) => c.bin === '/usr/sbin/screencapture'), false)

  // Valid windowId captures strictly with -l <windowId> and reads real 800x600 JPEG dimensions (not fabricated 16:9)
  const capturedMac = await macAdapter.captureWindowFrame(macFg, { maxWidth: 960 })
  assert.ok(capturedMac)
  const scCall = macCalls.find((c) => c.bin === '/usr/sbin/screencapture')
  assert.ok(scCall)
  assert.ok(scCall.args.includes('-l') && scCall.args.includes('777'))
  assert.equal(capturedMac.width, 800)
  assert.equal(capturedMac.height, 600)

  // Unparseable image bytes must return null dimensions (never fabricate 16:9)
  const macUnknownDim = createMacOsTimelineCaptureAdapter({
    execFileFn: async (bin, args) => {
      if (bin === '/usr/sbin/screencapture') {
        await writeFile(args[args.length - 1], Buffer.from([1, 2, 3, 4]))
      }
      return { stdout: '' }
    },
  })
  const unkFrame = await macUnknownDim.captureWindowFrame({ appId: 'org.zotero.zotero', appName: 'Zotero', windowId: 777 })
  assert.ok(unkFrame)
  assert.equal(unkFrame.width, null)
  assert.equal(unkFrame.height, null)

  // Windows: uses GetWindowRect(hWnd), never PrimaryScreen.Bounds, and skips capture when hwnd missing
  const winCalls = []
  const winAdapter = createWindowsTimelineCaptureAdapter({
    execFileFn: async (bin, args, opts) => {
      winCalls.push({ bin, args, env: opts?.env })
      const script = args.join(' ')
      if (script.includes('GetWindowRect')) {
        assert.equal(script.includes('PrimaryScreen.Bounds'), false, 'must never capture full PrimaryScreen.Bounds')
        assert.equal(opts?.env?.PHYTORY_TM_HWND, '9001')
        await writeFile(opts.env.PHYTORY_TM_FRAME_PATH, makeMinimalJpeg(640, 512))
        return { stdout: '640,512\n' }
      }
      return { stdout: '' }
    },
  })
  assert.equal(await winAdapter.captureWindowFrame({ appId: 'zotero.exe', appName: 'Zotero' }), null)
  assert.equal(winCalls.length, 0)
  const winFrame = await winAdapter.captureWindowFrame({ appId: 'zotero.exe', appName: 'Zotero', hwnd: 9001 })
  assert.ok(winFrame)
  assert.equal(winFrame.width, 640)
  assert.equal(winFrame.height, 512)
})

test('capture scheduler re-verifies foreground app whitelist around frame capture to prevent TOCTOU leakage', async (t) => {
  let nowMs = Date.parse('2026-12-19T12:00:00.000Z')
  const store = await createTempStore(t, () => nowMs)

  // Case 1: Focus switches from whitelisted Zotero to non-whitelisted 1Password DURING AX read
  let fgState = { appId: 'org.zotero.zotero', appName: 'Zotero', windowTitle: 'Paper', windowId: 101 }
  let frameCaptureCalls = 0
  const adapterSwitchDuringAx = {
    platform: 'darwin',
    async listSelectableApps() { return [] },
    async getForegroundWindow() { return fgState },
    async extractAccessibilityText() {
      fgState = { appId: 'com.1password', appName: '1Password', windowTitle: 'Vault', windowId: 202 }
      return 'Zotero text read before switch'
    },
    async captureWindowFrame() {
      frameCaptureCalls += 1
      return makeFrame(150)
    },
    async extractOcrText() { return '' },
  }
  const sched1 = createTimelineMemoryCaptureScheduler({
    store,
    adapter: adapterSwitchDuringAx,
    nowFn: () => nowMs,
    captureIntervalMs: 1000,
    enabled: true,
    whitelist: ['Zotero'],
  })
  const r1 = await sched1.tick()
  assert.equal(r1.captured, false)
  assert.equal(r1.reason, 'foreground_changed')
  assert.equal(frameCaptureCalls, 0, 'frame capture must NOT execute after foreground switched off whitelist')
  assert.equal((await store.getStats()).entryCount, 0)

  // Case 2: Focus switches DURING frame capture -> frame MUST NOT be stored
  nowMs += 5000
  let fgState2 = { appId: 'org.zotero.zotero', appName: 'Zotero', windowTitle: 'Paper', windowId: 101 }
  const adapterSwitchDuringFrame = {
    platform: 'darwin',
    async listSelectableApps() { return [] },
    async getForegroundWindow() { return fgState2 },
    async extractAccessibilityText() { return 'Zotero text' },
    async captureWindowFrame() {
      fgState2 = { appId: 'com.1password', appName: '1Password', windowTitle: 'Vault', windowId: 202 }
      return makeFrame(180)
    },
    async extractOcrText() { return '' },
  }
  const sched2 = createTimelineMemoryCaptureScheduler({
    store,
    adapter: adapterSwitchDuringFrame,
    nowFn: () => nowMs,
    captureIntervalMs: 1000,
    enabled: true,
    whitelist: ['Zotero'],
  })
  const r2 = await sched2.tick()
  assert.equal(r2.captured, false)
  assert.equal(r2.reason, 'foreground_changed')
  assert.equal((await store.getStats()).entryCount, 0)
})
