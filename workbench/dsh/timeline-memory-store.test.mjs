import assert from 'node:assert/strict'
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { registerLifoAfter } from './test-host.mjs'
import { createTimelineMemoryStore } from './timeline-memory-store.mjs'

const SAMPLE_PNG_HEADER = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
])

function makePayloadBytes(size, seed = 0x5a) {
  const buf = new Uint8Array(size)
  buf.set(SAMPLE_PNG_HEADER.subarray(0, Math.min(size, SAMPLE_PNG_HEADER.length)), 0)
  for (let i = SAMPLE_PNG_HEADER.length; i < size; i += 1) {
    buf[i] = (seed + i * 17) & 0xff
  }
  return buf
}

async function createTempRoot(t, prefix = 'phytory-timeline-store-') {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  registerLifoAfter(t, () => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }))
  return dir
}

test('timeline-memory-store isolates storage into 0o700/0o600 private dir, rejects symlinks, and leaves workspaces untouched', async (t) => {
  const root = await createTempRoot(t)
  const privateDir = join(root, 'private-timeline-memory')
  const workspaceDir = join(root, 'user-workspace')
  await mkdir(workspaceDir, { recursive: true })

  const store = await createTimelineMemoryStore({
    timelineMemoryDir: privateDir,
    nowFn: () => Date.parse('2026-12-19T10:00:00.000Z'),
  })
  registerLifoAfter(t, () => store.close())

  const ingest = await store.ingestCapture({
    appId: 'org.zotero.zotero',
    appName: 'Zotero',
    windowTitle: 'Dose-Response Paper',
    text: 'Observed IC50 = 12.4 nM in replicate B',
    textSource: 'ax',
    capturedAtMs: Date.parse('2026-12-19T10:00:00.000Z'),
    keyframe: {
      bytes: makePayloadBytes(512, 11),
      mediaType: 'image/png',
      width: 640,
      height: 360,
    },
  })
  assert.equal(ingest.stored, true)
  assert.ok(ingest.entryId)
  assert.ok(ingest.keyframeId)

  // Workspace stays completely empty (zero .phytory/ or timeline files)
  assert.deepEqual(await readdir(workspaceDir), [])

  // Private dir & files obey 0o700 / 0o600 permissions
  if (process.platform !== 'win32') {
    assert.equal((await stat(privateDir)).mode & 0o777, 0o700)
    assert.equal((await stat(join(privateDir, 'keyframes'))).mode & 0o777, 0o700)
    assert.equal((await stat(join(privateDir, 'timeline-memory.sqlite'))).mode & 0o777, 0o600)
    const kfFiles = await readdir(join(privateDir, 'keyframes'))
    assert.equal(kfFiles.length, 1)
    assert.equal((await stat(join(privateDir, 'keyframes', kfFiles[0]))).mode & 0o777, 0o600)
  }

  // Symlinked timelineMemoryDir must fail closed
  const symDir = join(root, 'sym-timeline')
  await symlink(privateDir, symDir)
  await assert.rejects(
    () => createTimelineMemoryStore({ timelineMemoryDir: symDir }),
    /symlink|symbolic link/i,
  )

  // Symlinked SQLite target inside real dir must fail closed
  const symDbDir = join(root, 'sym-db-dir')
  await mkdir(symDbDir, { recursive: true, mode: 0o700 })
  const decoyDb = join(root, 'decoy.sqlite')
  await writeFile(decoyDb, 'DECOY')
  await symlink(decoyDb, join(symDbDir, 'timeline-memory.sqlite'))
  await assert.rejects(
    () => createTimelineMemoryStore({ timelineMemoryDir: symDbDir }),
    /symlink|symbolic link/i,
  )
})

test('timeline-memory-store supports bilingual FTS5 search, app/time filters, keyframe retrieval, and traversal rejection', async (t) => {
  const root = await createTempRoot(t)
  const store = await createTimelineMemoryStore({
    timelineMemoryDir: join(root, 'tm'),
    nowFn: () => Date.parse('2026-12-19T12:00:00.000Z'),
  })
  registerLifoAfter(t, () => store.close())

  const frameBytes = makePayloadBytes(400, 42)
  const r1 = await store.ingestCapture({
    appId: 'org.zotero.zotero',
    appName: 'Zotero',
    windowTitle: 'Nature Methods Fig 2',
    text: 'The dose response curve peaks at 15 uM with 剂量反应曲线显著增强 in cohort A.',
    textSource: 'ax',
    capturedAtMs: Date.parse('2026-12-19T10:05:00.000Z'),
    keyframe: { bytes: frameBytes, mediaType: 'image/png', width: 800, height: 450 },
  })
  const r2 = await store.ingestCapture({
    appId: 'com.apple.Preview',
    appName: 'Preview',
    windowTitle: 'Supplement Table S1.pdf',
    text: 'Baseline control mean = 0.82 across 24 samples.',
    textSource: 'ocr',
    capturedAtMs: Date.parse('2026-12-19T11:30:00.000Z'),
  })

  // English FTS5 query
  const enRes = await store.search({ query: 'dose response', apps: ['Zotero'] })
  assert.equal(enRes.ok, true)
  assert.deepEqual(enRes.entryIds, [r1.entryId])
  assert.deepEqual(enRes.keyframeIds, [r1.keyframeId])
  assert.deepEqual(enRes.apps, ['Zotero'])
  assert.match(enRes.entries[0].snippet, /dose response/i)

  // Chinese CJK substring query (trigram FTS5)
  const zhRes = await store.search({ query: '剂量反应曲线' })
  assert.equal(zhRes.ok, true)
  assert.deepEqual(zhRes.entryIds, [r1.entryId])

  // Short 2-char CJK query fallback
  const shortZhRes = await store.search({ query: '显著' })
  assert.equal(shortZhRes.ok, true)
  assert.deepEqual(shortZhRes.entryIds, [r1.entryId])

  // Time range filter isolating r2
  const timeRes = await store.search({
    startTime: '2026-12-19T11:00:00.000Z',
    endTime: '2026-12-19T12:00:00.000Z',
  })
  assert.equal(timeRes.ok, true)
  assert.deepEqual(timeRes.entryIds, [r2.entryId])
  assert.deepEqual(timeRes.apps, ['Preview'])

  // Read keyframe bytes back accurately
  const kf = await store.getKeyframe(r1.keyframeId)
  assert.equal(kf.ok, true)
  assert.equal(kf.entryId, r1.entryId)
  assert.equal(kf.keyframeId, r1.keyframeId)
  assert.equal(kf.appName, 'Zotero')
  assert.equal(kf.mediaType, 'image/png')
  assert.equal(kf.width, 800)
  assert.equal(kf.height, 450)
  assert.deepEqual(Buffer.from(kf.data), Buffer.from(frameBytes))

  // Path traversal keyframe ID fails closed
  const badKf = await store.getKeyframe('../timeline-memory.sqlite')
  assert.equal(badKf.ok, false)
})

test('timeline-memory-store enforces retention days, FIFO byte hard quota (DB + keyframes), orphan cleanup, and targeted/full clear', async (t) => {
  const root = await createTempRoot(t)
  const tmDir = join(root, 'tm-quota')
  const dayMs = 24 * 60 * 60 * 1000
  let nowMs = Date.parse('2026-12-19T12:00:00.000Z')

  const store = await createTimelineMemoryStore({
    timelineMemoryDir: tmDir,
    retentionDays: 7,
    maxBytes: 180 * 1024, // compact quota to test deterministic FIFO eviction (DB + keyframes)
    safeWatermarkRatio: 0.85,
    nowFn: () => nowMs,
  })
  registerLifoAfter(t, () => store.close())

  // Plant an orphan keyframe file directly on disk; quota enforcement must clean it up
  const orphanPath = join(tmDir, 'keyframes', 'kf_orphan_stale.png')
  await writeFile(orphanPath, makePayloadBytes(4096, 99), { mode: 0o600 })

  // 1. Expired entry (8 days old) must be purged automatically
  const expired = await store.ingestCapture({
    appId: 'org.zotero.zotero',
    appName: 'Zotero',
    windowTitle: 'Old Paper',
    text: 'Ancient note from eight days ago',
    textSource: 'ax',
    capturedAtMs: nowMs - 8 * dayMs,
    keyframe: { bytes: makePayloadBytes(2048, 1), mediaType: 'image/png', width: 320, height: 180 },
  })
  assert.equal(expired.stored, true)
  const expiredSearch = await store.search({ query: 'Ancient' })
  assert.deepEqual(expiredSearch.entryIds, [])
  await assert.rejects(() => lstat(orphanPath), { code: 'ENOENT' })

  // 2. Insert 5 fresh entries with 32 KB keyframes each (~160 KB keyframes + SQLite DB > 180 KB quota)
  const ingested = []
  for (let i = 0; i < 5; i += 1) {
    const res = await store.ingestCapture({
      appId: i % 2 === 0 ? 'org.zotero.zotero' : 'com.apple.Preview',
      appName: i % 2 === 0 ? 'Zotero' : 'Preview',
      windowTitle: `Doc ${i}`,
      text: `Fresh research finding number ${i} with unique_token_${i}`,
      textSource: 'ax',
      capturedAtMs: nowMs - (5 - i) * 60_000,
      keyframe: { bytes: makePayloadBytes(32 * 1024, i + 10), mediaType: 'image/png', width: 640, height: 360 },
    })
    assert.equal(res.stored, true)
    ingested.push(res)
  }

  const statsAfterQuota = await store.getStats()
  assert.ok(
    statsAfterQuota.totalBytes <= 180 * 1024,
    `Expected totalBytes (${statsAfterQuota.totalBytes}) <= 180 KiB hard quota`,
  )
  assert.ok(statsAfterQuota.entryCount < 5, 'Oldest entries must be evicted FIFO when over quota')
  assert.ok(statsAfterQuota.entryCount >= 1, 'Newest entries must survive FIFO eviction')

  // Oldest entry (index 0) must be evicted from both index and keyframe directory
  const oldestLookup = await store.getKeyframe(ingested[0].keyframeId)
  assert.equal(oldestLookup.ok, false)
  // Newest entry (index 4) must still be retrievable
  const newestSearch = await store.search({ query: 'unique_token_4' })
  assert.deepEqual(newestSearch.entryIds, [ingested[4].entryId])
  const newestKf = await store.getKeyframe(ingested[4].keyframeId)
  assert.equal(newestKf.ok, true)

  // Keyframe files on disk strictly equal indexed keyframe count (zero orphans)
  const kfOnDisk = await readdir(join(tmDir, 'keyframes'))
  assert.equal(kfOnDisk.length, statsAfterQuota.keyframeCount)

  // 3. Targeted delete by app
  const freshPreview = await store.ingestCapture({
    appId: 'com.apple.Preview',
    appName: 'Preview',
    windowTitle: 'Target Preview',
    text: 'Preview exclusive keyword_alpha',
    textSource: 'ocr',
    capturedAtMs: nowMs + 1000,
    keyframe: { bytes: makePayloadBytes(1024, 7), mediaType: 'image/png', width: 320, height: 180 },
  })
  const delApp = await store.deleteByApp('Preview')
  assert.ok(delApp.deletedEntries >= 1)
  assert.deepEqual((await store.search({ apps: ['Preview'] })).entryIds, [])
  assert.equal((await store.getKeyframe(freshPreview.keyframeId)).ok, false)

  // 4. Targeted delete by time range
  const tEarly = nowMs + 10_000
  const tLate = nowMs + 30_000
  const earlyRec = await store.ingestCapture({
    appId: 'org.zotero.zotero',
    appName: 'Zotero',
    windowTitle: 'Range Early',
    text: 'range_early_marker',
    textSource: 'ax',
    capturedAtMs: tEarly,
    keyframe: { bytes: makePayloadBytes(1024, 8), mediaType: 'image/png', width: 320, height: 180 },
  })
  const lateRec = await store.ingestCapture({
    appId: 'org.zotero.zotero',
    appName: 'Zotero',
    windowTitle: 'Range Late',
    text: 'range_late_marker',
    textSource: 'ax',
    capturedAtMs: tLate,
    keyframe: { bytes: makePayloadBytes(1024, 9), mediaType: 'image/png', width: 320, height: 180 },
  })
  const delRange = await store.deleteByTimeRange({
    startTime: new Date(tEarly - 1000).toISOString(),
    endTime: new Date(tEarly + 1000).toISOString(),
  })
  assert.equal(delRange.deletedEntries, 1)
  assert.deepEqual((await store.search({ query: 'range_early_marker' })).entryIds, [])
  assert.equal((await store.getKeyframe(earlyRec.keyframeId)).ok, false)
  assert.deepEqual((await store.search({ query: 'range_late_marker' })).entryIds, [lateRec.entryId])

  // 5. Full clear deletes all index rows and keyframe files
  const cleared = await store.clearAll()
  assert.ok(cleared.deletedEntries >= 1)
  const finalStats = await store.getStats()
  assert.equal(finalStats.entryCount, 0)
  assert.equal(finalStats.keyframeCount, 0)
  assert.deepEqual(await readdir(join(tmDir, 'keyframes')), [])
})

test('ADR-0041 policy seams (CaptureFilterHook, StorageCodec, ReadPolicyHook) work end-to-end without changing core store code', async (t) => {
  const root = await createTempRoot(t)
  const tmDir = join(root, 'tm-seams')

  // Custom reversible XOR/Base64 codec so raw disk artifacts never store plaintext
  const xorKey = 0x5c
  const customCodec = {
    codecId: 'test-xor-v1',
    encodeText(plain) {
      const bytes = Buffer.from(String(plain), 'utf8')
      const out = Buffer.alloc(bytes.length)
      for (let i = 0; i < bytes.length; i += 1) out[i] = bytes[i] ^ xorKey
      return `ENC:${out.toString('base64')}`
    },
    decodeText(stored) {
      assert.ok(stored.startsWith('ENC:'))
      const bytes = Buffer.from(stored.slice(4), 'base64')
      const out = Buffer.alloc(bytes.length)
      for (let i = 0; i < bytes.length; i += 1) out[i] = bytes[i] ^ xorKey
      return out.toString('utf8')
    },
    encodeBytes(plain) {
      const out = new Uint8Array(plain.length)
      for (let i = 0; i < plain.length; i += 1) out[i] = plain[i] ^ xorKey
      return out
    },
    decodeBytes(stored) {
      const out = new Uint8Array(stored.length)
      for (let i = 0; i < stored.length; i += 1) out[i] = stored[i] ^ xorKey
      return out
    },
  }

  let policyMode = 'allow'
  const readPolicyEvents = []
  const store = await createTimelineMemoryStore({
    timelineMemoryDir: tmDir,
    nowFn: () => Date.parse('2026-12-19T14:00:00.000Z'),
    storageCodec: customCodec,
    captureFilter: {
      filter(candidate) {
        if (candidate.windowTitle.includes('Password')) {
          return { decision: 'drop', reason: 'sensitive_window' }
        }
        if (candidate.text.includes('SECRET_TOKEN')) {
          return {
            decision: 'redact',
            text: candidate.text.replaceAll('SECRET_TOKEN', '[REDACTED]'),
            ruleId: 'mask-secret',
          }
        }
        if (candidate.windowTitle.includes('CrashHook')) {
          throw new Error('boom')
        }
        return { decision: 'keep', text: candidate.text }
      },
    },
    readPolicy: {
      evaluate(context) {
        readPolicyEvents.push(context)
        if (policyMode === 'deny') return { decision: 'deny', reason: 'policy_blocked_for_audit' }
        if (policyMode === 'ask') return { decision: 'ask', reason: 'requires_approval' }
        if (policyMode === 'throw') throw new Error('policy_crash')
        return { decision: 'allow' }
      },
    },
  })
  registerLifoAfter(t, () => store.close())

  // 1. CaptureFilterHook drops sensitive window & throwing hook fails closed
  const dropped = await store.ingestCapture({
    appId: 'com.1password',
    appName: '1Password',
    windowTitle: 'Password Vault',
    text: 'super secret password',
    textSource: 'ax',
    keyframe: { bytes: makePayloadBytes(256, 3), mediaType: 'image/png', width: 320, height: 180 },
  })
  assert.equal(dropped.stored, false)
  assert.equal(dropped.reason, 'sensitive_window')

  const crashDropped = await store.ingestCapture({
    appId: 'org.zotero.zotero',
    appName: 'Zotero',
    windowTitle: 'CrashHook Window',
    text: 'should fail closed',
    textSource: 'ax',
  })
  assert.equal(crashDropped.stored, false)

  // 2. CaptureFilterHook redacts sensitive text; StorageCodec stores encoded text & bytes on disk
  const rawFrame = makePayloadBytes(300, 77)
  const kept = await store.ingestCapture({
    appId: 'org.zotero.zotero',
    appName: 'Zotero',
    windowTitle: 'Encoded Paper Note',
    text: 'Observed biomarker_xyz with SECRET_TOKEN in table 3',
    textSource: 'ax',
    keyframe: { bytes: rawFrame, mediaType: 'image/png', width: 640, height: 360 },
  })
  assert.equal(kept.stored, true)

  // Raw SQLite file and raw keyframe file on disk MUST NOT contain plaintext or raw PNG signature
  const rawDbBuf = await readFile(join(tmDir, 'timeline-memory.sqlite'))
  assert.equal(rawDbBuf.includes(Buffer.from('biomarker_xyz')), false)
  assert.equal(rawDbBuf.includes(Buffer.from('SECRET_TOKEN')), false)
  const kfFiles = await readdir(join(tmDir, 'keyframes'))
  assert.equal(kfFiles.length, 1)
  const rawKfBuf = await readFile(join(tmDir, 'keyframes', kfFiles[0]))
  assert.equal(Buffer.compare(rawKfBuf.subarray(0, 8), Buffer.from(SAMPLE_PNG_HEADER.subarray(0, 8))) === 0, false)

  // 3. Allowed ReadPolicyHook decodes via StorageCodec cleanly
  const searchAllowed = await store.search({ query: 'biomarker_xyz' }, { sessionId: 'sess-1' })
  assert.equal(searchAllowed.ok, true)
  assert.deepEqual(searchAllowed.entryIds, [kept.entryId])
  assert.match(searchAllowed.entries[0].snippet, /biomarker_xyz/)
  assert.match(searchAllowed.entries[0].snippet, /\[REDACTED\]/)
  assert.doesNotMatch(searchAllowed.entries[0].snippet, /SECRET_TOKEN/)

  const frameAllowed = await store.getKeyframe(kept.keyframeId, { sessionId: 'sess-1' })
  assert.equal(frameAllowed.ok, true)
  assert.deepEqual(Buffer.from(frameAllowed.data), Buffer.from(rawFrame))

  // 4. Denied, ask, or throwing ReadPolicyHook fails closed on both search and frame reads
  policyMode = 'deny'
  const searchDenied = await store.search({ query: 'biomarker_xyz' }, { sessionId: 'sess-1' })
  assert.equal(searchDenied.ok, false)
  assert.equal(searchDenied.denied, true)
  assert.equal(searchDenied.policyDecision, 'deny')
  assert.match(searchDenied.error, /policy_blocked_for_audit/)

  const frameDenied = await store.getKeyframe(kept.keyframeId, { sessionId: 'sess-1' })
  assert.equal(frameDenied.ok, false)
  assert.equal(frameDenied.denied, true)
  assert.equal(frameDenied.policyDecision, 'deny')

  policyMode = 'ask'
  const searchAsk = await store.search({ query: 'biomarker_xyz' })
  assert.equal(searchAsk.ok, false)
  assert.equal(searchAsk.denied, true)
  assert.equal(searchAsk.policyDecision, 'ask')

  policyMode = 'throw'
  const frameCrash = await store.getKeyframe(kept.keyframeId)
  assert.equal(frameCrash.ok, false)
  assert.equal(frameCrash.denied, true)
  assert.equal(frameCrash.policyDecision, 'deny')
  assert.ok(readPolicyEvents.length >= 6)
  assert.ok(readPolicyEvents.every((ev) => ev.sourceKind === 'desktop-timeline-memory'))
})

test('timeline-memory-store supports async StorageCodec, honors dropKeyframe, fails closed on codec_id mismatch, escapes LIKE wildcards, and locks close()', async (t) => {
  const root = await createTempRoot(t)
  const tmDir = join(root, 'tm-async-codec')

  const makeAsyncXorCodec = (codecId, xorKey) => ({
    codecId,
    async encodeText(plain) {
      await Promise.resolve()
      const bytes = Buffer.from(String(plain), 'utf8')
      const out = Buffer.alloc(bytes.length)
      for (let i = 0; i < bytes.length; i += 1) out[i] = bytes[i] ^ xorKey
      return `AENC:${out.toString('base64')}`
    },
    async decodeText(stored) {
      await Promise.resolve()
      assert.ok(typeof stored === 'string' && stored.startsWith('AENC:'))
      const bytes = Buffer.from(stored.slice(5), 'base64')
      const out = Buffer.alloc(bytes.length)
      for (let i = 0; i < bytes.length; i += 1) out[i] = bytes[i] ^ xorKey
      return out.toString('utf8')
    },
    async encodeBytes(plain) {
      await Promise.resolve()
      const out = new Uint8Array(plain.length)
      for (let i = 0; i < plain.length; i += 1) out[i] = plain[i] ^ xorKey
      return out
    },
    async decodeBytes(stored) {
      await Promise.resolve()
      const out = new Uint8Array(stored.length)
      for (let i = 0; i < stored.length; i += 1) out[i] = stored[i] ^ xorKey
      return out
    },
  })

  const seenFilterCandidates = []
  const asyncCodecA = makeAsyncXorCodec('async-xor-v1', 0x33)
  const storeA = await createTimelineMemoryStore({
    timelineMemoryDir: tmDir,
    nowFn: () => Date.parse('2026-12-19T15:00:00.000Z'),
    storageCodec: asyncCodecA,
    captureFilter: {
      async filter(candidate) {
        seenFilterCandidates.push(candidate)
        if (candidate.text.includes('DROP_MY_FRAME')) {
          return {
            decision: 'redact',
            text: candidate.text.replace('DROP_MY_FRAME', '[FRAME_REMOVED]'),
            dropKeyframe: true,
          }
        }
        return { decision: 'keep', text: candidate.text }
      },
    },
  })

  // 1. Async codec round-trip with keyframe
  const rawFrame = makePayloadBytes(280, 19)
  const kept = await storeA.ingestCapture({
    appId: 'org.zotero.zotero',
    appName: 'Zotero',
    windowTitle: 'Async Codec Paper',
    text: 'Observed signal_async_42 across cohort',
    textSource: 'ax',
    keyframe: { bytes: rawFrame, mediaType: 'image/png', width: 640, height: 360 },
  })
  assert.equal(kept.stored, true)
  assert.ok(kept.keyframeId)
  assert.equal(seenFilterCandidates[0].sourceKind, 'desktop-timeline-memory')

  const asyncSearch = await storeA.search({ query: 'signal_async_42' })
  assert.equal(asyncSearch.ok, true)
  assert.deepEqual(asyncSearch.entryIds, [kept.entryId])
  const asyncFrame = await storeA.getKeyframe(kept.keyframeId)
  assert.equal(asyncFrame.ok, true)
  assert.deepEqual(Buffer.from(asyncFrame.data), Buffer.from(rawFrame))

  // 2. dropKeyframe: true drops keyframe while preserving redacted text
  const redactedNoKf = await storeA.ingestCapture({
    appId: 'org.zotero.zotero',
    appName: 'Zotero',
    windowTitle: 'Sensitive Plot',
    text: 'Plot contains DROP_MY_FRAME marker',
    textSource: 'ax',
    keyframe: { bytes: makePayloadBytes(256, 21), mediaType: 'image/png', width: 640, height: 360 },
  })
  assert.equal(redactedNoKf.stored, true)
  assert.equal(redactedNoKf.keyframeId, undefined)
  const statsA = await storeA.getStats()
  assert.equal(statsA.keyframeCount, 1)

  // Close safely while serialized on lock
  await storeA.close()

  // 3. Reopen same DB with mismatched codec -> MUST fail closed on search & getKeyframe
  const storeB = await createTimelineMemoryStore({
    timelineMemoryDir: tmDir,
    nowFn: () => Date.parse('2026-12-19T15:05:00.000Z'),
    storageCodec: makeAsyncXorCodec('async-xor-v2', 0x77),
  })
  registerLifoAfter(t, () => storeB.close())

  const mismatchSearch = await storeB.search({ query: 'signal_async_42' })
  assert.equal(mismatchSearch.ok, false)
  assert.match(mismatchSearch.error, /codec/i)
  const mismatchAll = await storeB.search({})
  assert.equal(mismatchAll.ok, false)
  assert.match(mismatchAll.error, /codec/i)
  const mismatchKf = await storeB.getKeyframe(kept.keyframeId)
  assert.equal(mismatchKf.ok, false)
  assert.match(mismatchKf.error, /codec/i)

  // 4. SQLite LIKE wildcard characters (% and _) must be escaped literally
  const likeStore = await createTimelineMemoryStore({
    timelineMemoryDir: join(root, 'tm-like'),
    nowFn: () => Date.parse('2026-12-19T16:00:00.000Z'),
  })
  registerLifoAfter(t, () => likeStore.close())
  const literalPct = await likeStore.ingestCapture({
    appId: 'org.zotero.zotero',
    appName: 'Zotero',
    windowTitle: 'Stats',
    text: '准确率达到 100% 且参数为 a_b',
    textSource: 'ax',
  })
  await likeStore.ingestCapture({
    appId: 'org.zotero.zotero',
    appName: 'Zotero',
    windowTitle: 'Other',
    text: '编号 100X 且参数为 aXb',
    textSource: 'ax',
  })
  const pctRes = await likeStore.search({ query: '100%' })
  assert.equal(pctRes.ok, true)
  assert.deepEqual(pctRes.entryIds, [literalPct.entryId])
  const usRes = await likeStore.search({ query: 'a_b' })
  assert.equal(usRes.ok, true)
  assert.deepEqual(usRes.entryIds, [literalPct.entryId])
})
