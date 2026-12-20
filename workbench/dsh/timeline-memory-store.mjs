/**
 * Isolated Private Desktop Timeline Memory Store (ADR-0040 §3 / ADR-0041).
 *
 * Owns the per-user private `timelineMemoryDir` (`0o700` dir / `0o600` files,
 * symlink fail-closed) using Node 24 built-in `node:sqlite` (FTS5 unicode61 +
 * trigram indexes) and sparse compressed keyframe files.
 *
 * Strictly isolated from every workspace `.phytory/` directory, canvas exports,
 * and portable handoff packets. Wires all three ADR-0041 policy seams:
 *   - `CaptureFilterHook` before write
 *   - `StorageCodec` on text/keyframe persistence and readback
 *   - `ReadPolicyHook` before every search or keyframe read
 */
import { randomBytes } from 'node:crypto'
import { chmod, lstat, mkdir, readdir, stat, unlink } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  HardenedLocalFsError,
  SYMLINK_POLICIES,
  assertNoSymlinkFileTarget,
  atomicWriteFile,
  createSerialPathLock,
  isFilesystemRootPath,
  readConfinedFile,
  resolveConfinedPath,
} from '../../packages/workbench-protocols/src/hardened-local-fs.mjs'
import {
  DEFAULT_CAPTURE_FILTER_HOOK,
  DEFAULT_READ_POLICY_HOOK,
  PLAINTEXT_STORAGE_CODEC,
  applyCaptureFilter,
  evaluateReadPolicy,
  resolveStorageCodec,
} from '../../packages/workbench-protocols/src/local-data-policy-seams.mjs'
import {
  DEFAULT_TIMELINE_MAX_BYTES,
  DEFAULT_TIMELINE_RETENTION_DAYS,
  DEFAULT_TIMELINE_SAFE_WATERMARK_RATIO,
  buildTimelineMemoryReceiptPayload,
  formatTimelineMemorySnippet,
  isValidTimelineSafeId,
  isValidTimelineTextSource,
  normalizeTimelineAppIdentity,
  normalizeTimelineQuery,
} from '../../packages/workbench-protocols/src/timeline-memory-contract.mjs'

const DAY_MS = 24 * 60 * 60 * 1000
const DB_FILENAME = 'timeline-memory.sqlite'
const KEYFRAMES_SUBDIR = 'keyframes'
const MAX_CONTENT_CHARS = 64 * 1024
const MAX_TITLE_CHARS = 512
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/
const CJK_CHAR_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/

const MEDIA_TYPE_EXT = Object.freeze({
  'image/webp': '.webp',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
})

function extensionForMediaType(mediaType) {
  const lower = typeof mediaType === 'string' ? mediaType.trim().toLowerCase() : ''
  return MEDIA_TYPE_EXT[lower] ?? '.bin'
}

function generateTimelineId(prefix, nowMs) {
  const stamp = Math.max(0, Math.trunc(nowMs)).toString(36)
  const suffix = randomBytes(6).toString('hex')
  return `${prefix}_${stamp}_${suffix}`
}

function sanitizeBoundText(raw, maxChars) {
  const str = typeof raw === 'string' ? raw : String(raw ?? '')
  const cleaned = str.replace(/\0/g, '').trim()
  return cleaned.length > maxChars ? cleaned.slice(0, maxChars) : cleaned
}

function escapeFts5Literal(token) {
  return `"${token.replaceAll('"', '""')}"`
}

function splitQueryTerms(query) {
  return String(query ?? '')
    .trim()
    .split(/\s+/)
    .map((token) => token.trim())
    .filter(Boolean)
}

function buildUnicodeFtsQuery(terms) {
  const safe = terms
    .map((term) => term.replace(/[^\p{L}\p{N}_-]+/gu, ' ').trim())
    .flatMap((part) => part.split(/\s+/))
    .filter((token) => token.length > 0)
  if (safe.length === 0) return null
  return safe.map(escapeFts5Literal).join(' ')
}

function buildTrigramFtsQuery(terms) {
  const usable = terms.filter((term) => [...term].length >= 3)
  if (usable.length === 0) return null
  return usable.map(escapeFts5Literal).join(' ')
}

function textMatchesQueryTerms(haystack, terms) {
  if (terms.length === 0) return true
  const lower = haystack.toLowerCase()
  return terms.every((term) => lower.includes(term.toLowerCase()))
}

function escapeSqliteLikeTerm(term) {
  return String(term ?? '').replace(/[\\%_]/g, '\\$&')
}

function toUint8ArrayCopy(value) {
  if (value instanceof Uint8Array) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  }
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  }
  if (value instanceof ArrayBuffer) {
    return new Uint8Array(value)
  }
  throw new TypeError('StorageCodec bytes result must be a Uint8Array, ArrayBufferView, or ArrayBuffer')
}

class StorageCodecMismatchError extends Error {
  constructor(message) {
    super(message)
    this.name = 'StorageCodecMismatchError'
  }
}

async function chmodBestEffort(filePath, mode) {
  if (process.platform === 'win32') return
  try {
    await chmod(filePath, mode)
  } catch {
    /* ignore missing or unsupported fs chmod */
  }
}

async function assertPrivateDirectory(dirPath) {
  if (typeof dirPath !== 'string' || !dirPath.trim() || CONTROL_CHAR_RE.test(dirPath)) {
    throw new HardenedLocalFsError('timelineMemoryDir must be a valid non-empty absolute path', {
      code: 'ERR_UNSAFE_ROOT',
      status: 403,
      reason: 'unsafe_root',
    })
  }
  const trimmed = dirPath.trim()
  if (!isAbsolute(trimmed)) {
    throw new HardenedLocalFsError('timelineMemoryDir must be an absolute path', {
      code: 'ERR_UNSAFE_ROOT',
      status: 403,
      reason: 'unsafe_root',
    })
  }
  const resolved = resolve(trimmed)
  if (isFilesystemRootPath(resolved)) {
    throw new HardenedLocalFsError('Refusing filesystem root as timelineMemoryDir', {
      code: 'ERR_UNSAFE_ROOT',
      status: 403,
      reason: 'unsafe_root',
    })
  }
  try {
    const st = await lstat(resolved)
    if (st.isSymbolicLink()) {
      throw new HardenedLocalFsError(`Symbolic link timelineMemoryDir rejected: ${resolved}`, {
        code: 'ERR_SYMLINK_REJECTED',
        status: 403,
        reason: 'symlink',
      })
    }
    if (!st.isDirectory()) {
      throw new HardenedLocalFsError(`timelineMemoryDir is not a directory: ${resolved}`, {
        code: 'ERR_NOT_DIRECTORY',
        status: 403,
        reason: 'not_directory',
      })
    }
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
  await assertNoSymlinkFileTarget(join(resolved, DB_FILENAME))
  await mkdir(resolved, { recursive: true, mode: 0o700 })
  await chmodBestEffort(resolved, 0o700)

  const keyframesDir = join(resolved, KEYFRAMES_SUBDIR)
  const kfCheck = await resolveConfinedPath({
    rootDir: resolved,
    segments: [KEYFRAMES_SUBDIR],
    symlinkPolicy: SYMLINK_POLICIES.REJECT_ALL,
    expect: 'directory',
    allowMissing: true,
  })
  if (!kfCheck.ok) {
    throw new HardenedLocalFsError(`Unsafe timeline keyframes directory (${kfCheck.reason})`, {
      code: kfCheck.code ?? 'ERR_SYMLINK_REJECTED',
      status: 403,
      reason: kfCheck.reason,
    })
  }
  await mkdir(keyframesDir, { recursive: true, mode: 0o700 })
  await chmodBestEffort(keyframesDir, 0o700)

  return {
    rootDir: resolved,
    dbPath: join(resolved, DB_FILENAME),
    keyframesDir,
  }
}

async function fileSizeIfExists(filePath) {
  try {
    const st = await lstat(filePath)
    if (st.isFile() && !st.isSymbolicLink()) return st.size
  } catch {
    /* ignore ENOENT */
  }
  return 0
}

/**
 * Create an isolated Desktop Timeline Memory SQLite + Keyframes store.
 */
export async function createTimelineMemoryStore({
  timelineMemoryDir,
  retentionDays = DEFAULT_TIMELINE_RETENTION_DAYS,
  maxBytes = DEFAULT_TIMELINE_MAX_BYTES,
  safeWatermarkRatio = DEFAULT_TIMELINE_SAFE_WATERMARK_RATIO,
  nowFn = () => Date.now(),
  storageCodec = PLAINTEXT_STORAGE_CODEC,
  captureFilter = DEFAULT_CAPTURE_FILTER_HOOK,
  readPolicy = DEFAULT_READ_POLICY_HOOK,
  lock = createSerialPathLock(),
} = {}) {
  const codec = resolveStorageCodec(storageCodec)
  const isPlaintextCodec = codec.codecId === PLAINTEXT_STORAGE_CODEC.codecId
  const { rootDir, dbPath, keyframesDir } = await assertPrivateDirectory(timelineMemoryDir)

  let currentRetentionDays = Number.isFinite(retentionDays) && retentionDays >= 1
    ? Math.trunc(retentionDays)
    : DEFAULT_TIMELINE_RETENTION_DAYS
  let currentMaxBytes = Number.isFinite(maxBytes) && maxBytes >= 1024
    ? Math.trunc(maxBytes)
    : DEFAULT_TIMELINE_MAX_BYTES
  const watermarkRatio = Number.isFinite(safeWatermarkRatio) && safeWatermarkRatio > 0.1 && safeWatermarkRatio <= 1
    ? safeWatermarkRatio
    : DEFAULT_TIMELINE_SAFE_WATERMARK_RATIO

  let closed = false
  const db = new DatabaseSync(dbPath)
  db.exec(`
    PRAGMA auto_vacuum = FULL;
    PRAGMA journal_mode = DELETE;
    PRAGMA synchronous = NORMAL;
    CREATE TABLE IF NOT EXISTS timeline_entries (
      id TEXT PRIMARY KEY,
      app_id TEXT NOT NULL,
      app_name TEXT NOT NULL,
      window_title TEXT NOT NULL,
      content TEXT NOT NULL,
      text_source TEXT NOT NULL,
      captured_at_ms INTEGER NOT NULL,
      captured_at_iso TEXT NOT NULL,
      keyframe_id TEXT,
      keyframe_file TEXT,
      keyframe_media_type TEXT,
      keyframe_width INTEGER,
      keyframe_height INTEGER,
      keyframe_bytes INTEGER NOT NULL DEFAULT 0,
      codec_id TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_timeline_entries_captured ON timeline_entries (captured_at_ms ASC, id ASC);
    CREATE INDEX IF NOT EXISTS idx_timeline_entries_app ON timeline_entries (app_name COLLATE NOCASE, captured_at_ms DESC);
    CREATE INDEX IF NOT EXISTS idx_timeline_entries_keyframe ON timeline_entries (keyframe_id);
    CREATE VIRTUAL TABLE IF NOT EXISTS timeline_entries_fts USING fts5(
      entry_id UNINDEXED,
      app_name,
      window_title,
      content,
      tokenize = 'unicode61'
    );
    CREATE VIRTUAL TABLE IF NOT EXISTS timeline_entries_trigram USING fts5(
      entry_id UNINDEXED,
      app_name,
      window_title,
      content,
      tokenize = 'trigram'
    );
  `)
  await chmodBestEffort(dbPath, 0o600)

  const stmtInsertEntry = db.prepare(`
    INSERT INTO timeline_entries (
      id, app_id, app_name, window_title, content, text_source,
      captured_at_ms, captured_at_iso,
      keyframe_id, keyframe_file, keyframe_media_type, keyframe_width, keyframe_height, keyframe_bytes,
      codec_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)
  const stmtInsertFts = db.prepare(`
    INSERT INTO timeline_entries_fts (entry_id, app_name, window_title, content)
    VALUES (?, ?, ?, ?)
  `)
  const stmtInsertTrigram = db.prepare(`
    INSERT INTO timeline_entries_trigram (entry_id, app_name, window_title, content)
    VALUES (?, ?, ?, ?)
  `)
  const stmtDeleteEntry = db.prepare('DELETE FROM timeline_entries WHERE id = ?')
  const stmtDeleteFts = db.prepare('DELETE FROM timeline_entries_fts WHERE entry_id = ?')
  const stmtDeleteTrigram = db.prepare('DELETE FROM timeline_entries_trigram WHERE entry_id = ?')
  const stmtSelectKeyframeById = db.prepare('SELECT * FROM timeline_entries WHERE keyframe_id = ? LIMIT 1')
  const stmtSelectAllKeyframeFiles = db.prepare('SELECT keyframe_file FROM timeline_entries WHERE keyframe_file IS NOT NULL')
  const stmtSelectExpired = db.prepare('SELECT id, keyframe_file FROM timeline_entries WHERE captured_at_ms < ?')
  const stmtSelectOldest = db.prepare('SELECT id, keyframe_file FROM timeline_entries ORDER BY captured_at_ms ASC, id ASC LIMIT ?')
  const stmtCountEntries = db.prepare('SELECT COUNT(*) AS count FROM timeline_entries')

  function assertOpen() {
    if (closed) {
      throw new Error('TimelineMemoryStore is closed')
    }
  }

  async function measureDiskUsage() {
    let dbBytes = 0
    for (const suffix of ['', '-journal', '-wal', '-shm']) {
      dbBytes += await fileSizeIfExists(`${dbPath}${suffix}`)
    }
    let keyframeBytes = 0
    let keyframeFileCount = 0
    const entries = await readdir(keyframesDir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (!entry.isFile() || entry.isSymbolicLink()) continue
      const st = await stat(join(keyframesDir, entry.name)).catch(() => null)
      if (st?.isFile()) {
        keyframeBytes += st.size
        keyframeFileCount += 1
      }
    }
    return {
      dbBytes,
      keyframeBytes,
      keyframeFileCount,
      totalBytes: dbBytes + keyframeBytes,
    }
  }

  async function unlinkKeyframeFileSafe(fileName) {
    if (!isValidTimelineSafeId(fileName)) return false
    const resolved = await resolveConfinedPath({
      rootDir: keyframesDir,
      segments: [fileName],
      symlinkPolicy: SYMLINK_POLICIES.REJECT_ALL,
      expect: 'file',
      allowMissing: false,
    })
    if (!resolved.ok) return false
    try {
      await unlink(resolved.targetReal)
      return true
    } catch {
      return false
    }
  }

  async function cleanupOrphanKeyframes() {
    const referenced = new Set(
      stmtSelectAllKeyframeFiles.all().map((row) => String(row.keyframe_file ?? '')).filter(Boolean),
    )
    const files = await readdir(keyframesDir, { withFileTypes: true }).catch(() => [])
    let removed = 0
    for (const entry of files) {
      if (referenced.has(entry.name)) continue
      const target = join(keyframesDir, entry.name)
      try {
        const st = await lstat(target)
        if (st.isFile() && !st.isSymbolicLink()) {
          await unlink(target)
          removed += 1
        }
      } catch {
        /* ignore concurrent removal */
      }
    }
    return removed
  }

  async function deleteRowsAndKeyframes(rows) {
    if (!Array.isArray(rows) || rows.length === 0) {
      return { deletedEntries: 0, deletedKeyframes: 0 }
    }
    let deletedKeyframes = 0
    db.exec('BEGIN')
    try {
      for (const row of rows) {
        stmtDeleteEntry.run(row.id)
        stmtDeleteFts.run(row.id)
        stmtDeleteTrigram.run(row.id)
      }
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
    for (const row of rows) {
      if (typeof row.keyframe_file === 'string' && row.keyframe_file) {
        if (await unlinkKeyframeFileSafe(row.keyframe_file)) {
          deletedKeyframes += 1
        }
      }
    }
    return { deletedEntries: rows.length, deletedKeyframes }
  }

  async function vacuumIfNeeded() {
    try {
      db.exec('VACUUM')
      await chmodBestEffort(dbPath, 0o600)
    } catch {
      /* ignore transient vacuum failure */
    }
  }

  async function enforceQuotaUnlocked(nowMs = nowFn()) {
    assertOpen()
    let evictedEntries = 0
    let evictedKeyframes = 0

    // 1. Purge entries older than retentionDays
    const cutoffMs = Math.trunc(nowMs) - currentRetentionDays * DAY_MS
    const expiredRows = stmtSelectExpired.all(cutoffMs)
    if (expiredRows.length > 0) {
      const res = await deleteRowsAndKeyframes(expiredRows)
      evictedEntries += res.deletedEntries
      evictedKeyframes += res.deletedKeyframes
    }

    // 2. Remove orphan keyframe files not referenced in DB
    evictedKeyframes += await cleanupOrphanKeyframes()

    // 3. Enforce hard byte ceiling (SQLite DB + keyframes) via deterministic oldest-first FIFO
    let usage = await measureDiskUsage()
    if (usage.totalBytes > currentMaxBytes) {
      const safeTarget = Math.min(currentMaxBytes, Math.floor(currentMaxBytes * watermarkRatio))
      while (usage.totalBytes > safeTarget) {
        const remaining = Number(stmtCountEntries.get()?.count ?? 0)
        if (remaining <= 0) break
        const batchSize = remaining > 25 ? 10 : 1
        const oldestRows = stmtSelectOldest.all(batchSize)
        if (oldestRows.length === 0) break
        const res = await deleteRowsAndKeyframes(oldestRows)
        evictedEntries += res.deletedEntries
        evictedKeyframes += res.deletedKeyframes
        usage = await measureDiskUsage()
        if (usage.totalBytes > safeTarget && usage.dbBytes > safeTarget / 2) {
          await vacuumIfNeeded()
          usage = await measureDiskUsage()
        }
      }
      if (usage.totalBytes > currentMaxBytes) {
        await vacuumIfNeeded()
        usage = await measureDiskUsage()
      }
    } else if (evictedEntries > 0) {
      await vacuumIfNeeded()
      usage = await measureDiskUsage()
    }

    await chmodBestEffort(dbPath, 0o600)
    return {
      evictedEntries,
      evictedKeyframes,
      usage,
    }
  }

  async function decodeRow(row) {
    const rowCodecId = typeof row.codec_id === 'string' && row.codec_id.trim() !== ''
      ? row.codec_id.trim()
      : ''
    if (rowCodecId !== codec.codecId) {
      throw new StorageCodecMismatchError(
        `StorageCodec mismatch for entry ${row.id}: expected "${codec.codecId}", found "${rowCodecId || 'missing'}"`,
      )
    }
    const entryId = String(row.id)
    const windowTitle = rowCodecId === PLAINTEXT_STORAGE_CODEC.codecId
      ? String(row.window_title ?? '')
      : String(await codec.decodeText(String(row.window_title ?? ''), { purpose: 'timeline-window-title', resourceId: entryId }))
    const content = rowCodecId === PLAINTEXT_STORAGE_CODEC.codecId
      ? String(row.content ?? '')
      : String(await codec.decodeText(String(row.content ?? ''), { purpose: 'timeline-content', resourceId: entryId }))
    return {
      id: entryId,
      appId: String(row.app_id),
      appName: String(row.app_name),
      windowTitle,
      content,
      textSource: String(row.text_source),
      capturedAtMs: Number(row.captured_at_ms),
      capturedAtIso: String(row.captured_at_iso),
      keyframeId: row.keyframe_id ? String(row.keyframe_id) : undefined,
      keyframeFile: row.keyframe_file ? String(row.keyframe_file) : undefined,
      keyframeMediaType: row.keyframe_media_type ? String(row.keyframe_media_type) : undefined,
      keyframeWidth: row.keyframe_width !== null && row.keyframe_width !== undefined ? Number(row.keyframe_width) : undefined,
      keyframeHeight: row.keyframe_height !== null && row.keyframe_height !== undefined ? Number(row.keyframe_height) : undefined,
      keyframeBytes: Number(row.keyframe_bytes ?? 0),
      codecId: rowCodecId,
    }
  }

  function buildFilterClause(normalizedQuery, alias = 'e') {
    const clauses = []
    const params = []
    if (normalizedQuery.apps.length > 0) {
      const appConds = normalizedQuery.apps.map(() => `(LOWER(${alias}.app_name) = ? OR LOWER(${alias}.app_id) = ?)`)
      clauses.push(`(${appConds.join(' OR ')})`)
      for (const app of normalizedQuery.apps) {
        const lower = app.toLowerCase()
        params.push(lower, lower)
      }
    }
    if (normalizedQuery.startTimeMs !== undefined) {
      clauses.push(`${alias}.captured_at_ms >= ?`)
      params.push(normalizedQuery.startTimeMs)
    }
    if (normalizedQuery.endTimeMs !== undefined) {
      clauses.push(`${alias}.captured_at_ms <= ?`)
      params.push(normalizedQuery.endTimeMs)
    }
    return { clauses, params }
  }

  async function ingestCapture(candidate) {
    return lock.withLock(rootDir, async () => {
      assertOpen()
      const identity = normalizeTimelineAppIdentity(candidate)
      if (!identity) {
        return { stored: false, reason: 'invalid_app_identity' }
      }
      const capturedAtMs = typeof candidate?.capturedAtMs === 'number' && Number.isFinite(candidate.capturedAtMs)
        ? Math.trunc(candidate.capturedAtMs)
        : Math.trunc(nowFn())
      const capturedAtIso = new Date(capturedAtMs).toISOString()
      const rawTitle = sanitizeBoundText(candidate?.windowTitle ?? '', MAX_TITLE_CHARS)
      const rawText = sanitizeBoundText(candidate?.text ?? '', MAX_CONTENT_CHARS)
      const textSource = isValidTimelineTextSource(candidate?.textSource) ? candidate.textSource : 'ax'
      const rawKeyframe = candidate?.keyframe && candidate.keyframe.bytes && candidate.keyframe.bytes.length > 0
        ? candidate.keyframe
        : null

      // ADR-0041 CaptureFilterHook seam (defaults to keep; custom hooks fail closed on error)
      const filterVerdict = await applyCaptureFilter(captureFilter, {
        sourceKind: 'desktop-timeline-memory',
        appId: identity.appId,
        appName: identity.appName,
        windowTitle: rawTitle,
        text: rawText,
        textSource,
        hasKeyframe: Boolean(rawKeyframe),
        capturedAt: capturedAtIso,
      })
      if (filterVerdict.decision === 'drop') {
        return { stored: false, reason: filterVerdict.reason ?? 'dropped_by_capture_filter' }
      }

      const effectiveText = sanitizeBoundText(
        filterVerdict.text !== undefined ? filterVerdict.text : rawText,
        MAX_CONTENT_CHARS,
      )
      const effectiveKeyframe = filterVerdict.decision === 'redact' && filterVerdict.dropKeyframe === true
        ? null
        : rawKeyframe

      if (!effectiveText && !effectiveKeyframe) {
        return { stored: false, reason: 'empty_capture' }
      }

      const entryId = isValidTimelineSafeId(candidate?.id)
        ? candidate.id
        : generateTimelineId('tm', capturedAtMs)
      let keyframeId = null
      let keyframeFile = null
      let keyframeMediaType = null
      let keyframeWidth = null
      let keyframeHeight = null
      let keyframeBytes = 0

      if (effectiveKeyframe) {
        keyframeId = isValidTimelineSafeId(effectiveKeyframe.id)
          ? effectiveKeyframe.id
          : generateTimelineId('kf', capturedAtMs)
        keyframeMediaType = typeof effectiveKeyframe.mediaType === 'string' && effectiveKeyframe.mediaType.trim()
          ? effectiveKeyframe.mediaType.trim().toLowerCase()
          : 'image/jpeg'
        const ext = extensionForMediaType(keyframeMediaType)
        keyframeFile = `${keyframeId}${ext}`
        keyframeWidth = Number.isInteger(effectiveKeyframe.width) && effectiveKeyframe.width > 0
          ? effectiveKeyframe.width
          : null
        keyframeHeight = Number.isInteger(effectiveKeyframe.height) && effectiveKeyframe.height > 0
          ? effectiveKeyframe.height
          : null

        const encodedBytes = toUint8ArrayCopy(
          await codec.encodeBytes(effectiveKeyframe.bytes, { purpose: 'timeline-frame', resourceId: keyframeId }),
        )
        keyframeBytes = encodedBytes.byteLength
        await atomicWriteFile({
          rootDir: keyframesDir,
          relativePath: keyframeFile,
          content: encodedBytes,
          mode: 0o600,
          dirMode: 0o700,
          allowMissingRoot: false,
        })
      }

      // ADR-0041 StorageCodec seam (plaintext by default; encoded at rest when custom codec injected)
      const storedTitle = String(await codec.encodeText(rawTitle, { purpose: 'timeline-window-title', resourceId: entryId }))
      const storedContent = String(await codec.encodeText(effectiveText, { purpose: 'timeline-content', resourceId: entryId }))

      db.exec('BEGIN')
      try {
        stmtInsertEntry.run(
          entryId,
          identity.appId,
          identity.appName,
          storedTitle,
          storedContent,
          textSource,
          capturedAtMs,
          capturedAtIso,
          keyframeId,
          keyframeFile,
          keyframeMediaType,
          keyframeWidth,
          keyframeHeight,
          keyframeBytes,
          codec.codecId,
        )
        if (isPlaintextCodec) {
          stmtInsertFts.run(entryId, identity.appName, storedTitle, storedContent)
          stmtInsertTrigram.run(entryId, identity.appName, storedTitle, storedContent)
        }
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        if (keyframeFile) {
          await unlinkKeyframeFileSafe(keyframeFile)
        }
        throw error
      }

      const quota = await enforceQuotaUnlocked(nowFn())
      return {
        stored: true,
        entryId,
        ...(keyframeId ? { keyframeId } : {}),
        capturedAt: capturedAtIso,
        evictedEntries: quota.evictedEntries,
        evictedKeyframes: quota.evictedKeyframes,
      }
    })
  }

  async function search(rawQuery = {}, readContext = {}) {
    assertOpen()
    const normalized = normalizeTimelineQuery(rawQuery)
    if (!normalized.ok) {
      return { ok: false, error: normalized.error }
    }
    const q = normalized.value
    const queryTimeRange = q.startTimeIso || q.endTimeIso
      ? {
          ...(q.startTimeIso ? { start: q.startTimeIso } : {}),
          ...(q.endTimeIso ? { end: q.endTimeIso } : {}),
        }
      : undefined

    // ADR-0041 ReadPolicyHook seam (allow-first by default; fail-closed on deny/ask/error)
    const verdict = await evaluateReadPolicy(readPolicy, {
      sourceKind: 'desktop-timeline-memory',
      action: 'search',
      query: q.query,
      apps: q.apps,
      ...(queryTimeRange ? { timeRange: queryTimeRange } : {}),
      ...(readContext && typeof readContext === 'object' ? readContext : {}),
    })
    if (verdict.decision !== 'allow') {
      return {
        ok: false,
        denied: true,
        policyDecision: verdict.decision,
        error: `Timeline memory read blocked by ReadPolicyHook (${verdict.reason ?? verdict.decision})`,
      }
    }

    return lock.withLock(rootDir, async () => {
      assertOpen()
      try {
        const terms = splitQueryTerms(q.query)
        const { clauses, params } = buildFilterClause(q, 'e')
        const baseWhere = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
        const matchedMap = new Map()

        if (terms.length === 0) {
          const rows = db.prepare(`
            SELECT e.* FROM timeline_entries e
            ${baseWhere}
            ORDER BY e.captured_at_ms DESC, e.id DESC
            LIMIT ?
          `).all(...params, q.limit)
          for (const row of rows) {
            matchedMap.set(String(row.id), await decodeRow(row))
          }
        } else {
          // 1. Plaintext FTS5 path (unicode61 + trigram for CJK 3+ chars + bounded LIKE fallback for 1-2 char terms)
          const needsTrigram = terms.some((term) => CJK_CHAR_RE.test(term) && [...term].length >= 3)
          const hasShortCjk = terms.some((term) => CJK_CHAR_RE.test(term) && [...term].length < 3)
          const unicodeQuery = !needsTrigram && !hasShortCjk ? buildUnicodeFtsQuery(terms) : null
          const trigramQuery = needsTrigram ? buildTrigramFtsQuery(terms) : null

          if (unicodeQuery) {
            try {
              const rows = db.prepare(`
                SELECT e.* FROM timeline_entries_fts f
                JOIN timeline_entries e ON e.id = f.entry_id
                WHERE timeline_entries_fts MATCH ?
                ${clauses.length > 0 ? `AND ${clauses.join(' AND ')}` : ''}
                ORDER BY bm25(timeline_entries_fts), e.captured_at_ms DESC
                LIMIT ?
              `).all(unicodeQuery, ...params, q.limit)
              for (const row of rows) {
                const decoded = await decodeRow(row)
                if (textMatchesQueryTerms(`${decoded.appName} ${decoded.windowTitle} ${decoded.content}`, terms)) {
                  matchedMap.set(decoded.id, decoded)
                }
              }
            } catch (err) {
              if (err instanceof StorageCodecMismatchError) throw err
              /* fall back to substring filter below */
            }
          }

          if (trigramQuery && matchedMap.size < q.limit) {
            try {
              const rows = db.prepare(`
                SELECT e.* FROM timeline_entries_trigram f
                JOIN timeline_entries e ON e.id = f.entry_id
                WHERE timeline_entries_trigram MATCH ?
                ${clauses.length > 0 ? `AND ${clauses.join(' AND ')}` : ''}
                ORDER BY e.captured_at_ms DESC
                LIMIT ?
              `).all(trigramQuery, ...params, q.limit)
              for (const row of rows) {
                if (matchedMap.has(String(row.id))) continue
                const decoded = await decodeRow(row)
                if (textMatchesQueryTerms(`${decoded.appName} ${decoded.windowTitle} ${decoded.content}`, terms)) {
                  matchedMap.set(decoded.id, decoded)
                }
              }
            } catch (err) {
              if (err instanceof StorageCodecMismatchError) throw err
              /* fall back to substring filter below */
            }
          }

          // Plaintext short-term / partial-substring fallback when FTS5 cannot tokenize <3 char CJK or symbols
          if (matchedMap.size < q.limit) {
            const likeClauses = terms.map(
              () => "(e.app_name LIKE ? ESCAPE '\\' OR e.window_title LIKE ? ESCAPE '\\' OR e.content LIKE ? ESCAPE '\\')",
            )
            const likeParams = []
            for (const term of terms) {
              const pattern = `%${escapeSqliteLikeTerm(term)}%`
              likeParams.push(pattern, pattern, pattern)
            }
            const ptWhere = [
              "e.codec_id = 'plaintext-v1'",
              ...clauses,
              ...likeClauses,
            ].join(' AND ')
            const rows = db.prepare(`
              SELECT e.* FROM timeline_entries e
              WHERE ${ptWhere}
              ORDER BY e.captured_at_ms DESC
              LIMIT ?
            `).all(...params, ...likeParams, q.limit)
            for (const row of rows) {
              if (!matchedMap.has(String(row.id))) {
                matchedMap.set(String(row.id), await decodeRow(row))
              }
            }
          }

          // 2. Non-plaintext (custom StorageCodec) rows: decode and match in memory
          if (matchedMap.size < q.limit) {
            const encodedWhere = [
              "e.codec_id != 'plaintext-v1'",
              ...clauses,
            ].join(' AND ')
            const encodedRows = db.prepare(`
              SELECT e.* FROM timeline_entries e
              WHERE ${encodedWhere}
              ORDER BY e.captured_at_ms DESC
              LIMIT 500
            `).all(...params)
            for (const row of encodedRows) {
              if (matchedMap.size >= q.limit) break
              if (matchedMap.has(String(row.id))) continue
              const decoded = await decodeRow(row)
              if (textMatchesQueryTerms(`${decoded.appName} ${decoded.windowTitle} ${decoded.content}`, terms)) {
                matchedMap.set(decoded.id, decoded)
              }
            }
          }
        }

        const entries = [...matchedMap.values()].slice(0, q.limit).map((row) => ({
          id: row.id,
          appName: row.appName,
          appId: row.appId,
          windowTitle: row.windowTitle,
          capturedAt: row.capturedAtIso,
          textSource: row.textSource,
          snippet: formatTimelineMemorySnippet(row.content || row.windowTitle, q.query),
          ...(row.keyframeId ? { keyframeId: row.keyframeId } : {}),
        }))

        return buildTimelineMemoryReceiptPayload({
          entries,
          queryTimeRange,
          totalMatched: entries.length,
        })
      } catch (err) {
        if (err instanceof StorageCodecMismatchError) {
          return { ok: false, codecMismatch: true, error: err.message }
        }
        throw err
      }
    })
  }

  async function getKeyframe(rawKeyframeId, readContext = {}) {
    assertOpen()
    if (!isValidTimelineSafeId(rawKeyframeId)) {
      return { ok: false, error: 'Invalid keyframeId' }
    }

    // ADR-0041 ReadPolicyHook seam (allow-first by default; fail-closed on deny/ask/error)
    const verdict = await evaluateReadPolicy(readPolicy, {
      sourceKind: 'desktop-timeline-memory',
      action: 'read-frame',
      keyframeId: rawKeyframeId,
      ...(readContext && typeof readContext === 'object' ? readContext : {}),
    })
    if (verdict.decision !== 'allow') {
      return {
        ok: false,
        denied: true,
        policyDecision: verdict.decision,
        error: `Timeline memory keyframe read blocked by ReadPolicyHook (${verdict.reason ?? verdict.decision})`,
      }
    }

    return lock.withLock(rootDir, async () => {
      assertOpen()
      const rawRow = stmtSelectKeyframeById.get(rawKeyframeId)
      if (!rawRow || !rawRow.keyframe_file) {
        return { ok: false, error: `Keyframe not found: ${rawKeyframeId}` }
      }
      let row
      try {
        row = await decodeRow(rawRow)
      } catch (err) {
        if (err instanceof StorageCodecMismatchError) {
          return { ok: false, codecMismatch: true, error: err.message }
        }
        throw err
      }
      if (!isValidTimelineSafeId(row.keyframeFile)) {
        return { ok: false, error: 'Corrupt keyframe filename metadata' }
      }
      const readRes = await readConfinedFile({
        rootDir: keyframesDir,
        segments: [row.keyframeFile],
        symlinkPolicy: SYMLINK_POLICIES.REJECT_ALL,
      })
      if (!readRes.ok || !readRes.body) {
        return { ok: false, error: `Keyframe file missing or inaccessible: ${rawKeyframeId}` }
      }
      const decodedBytes = row.codecId === PLAINTEXT_STORAGE_CODEC.codecId
        ? new Uint8Array(readRes.body.buffer, readRes.body.byteOffset, readRes.body.byteLength)
        : toUint8ArrayCopy(await codec.decodeBytes(readRes.body, { purpose: 'timeline-frame', resourceId: row.keyframeId }))

      return {
        ok: true,
        entryId: row.id,
        keyframeId: row.keyframeId,
        appName: row.appName,
        appId: row.appId,
        windowTitle: row.windowTitle,
        capturedAt: row.capturedAtIso,
        mediaType: row.keyframeMediaType ?? 'image/jpeg',
        width: row.keyframeWidth ?? null,
        height: row.keyframeHeight ?? null,
        bytes: decodedBytes.byteLength,
        data: decodedBytes,
      }
    })
  }

  async function getStats() {
    return lock.withLock(rootDir, async () => {
      assertOpen()
      const usage = await measureDiskUsage()
      const summary = db.prepare(`
        SELECT
          COUNT(*) AS entry_count,
          SUM(CASE WHEN keyframe_id IS NOT NULL THEN 1 ELSE 0 END) AS keyframe_count,
          MIN(captured_at_iso) AS oldest_at,
          MAX(captured_at_iso) AS newest_at
        FROM timeline_entries
      `).get()
      const appRows = db.prepare(`
        SELECT
          app_name,
          MIN(app_id) AS app_id,
          COUNT(*) AS entry_count,
          SUM(CASE WHEN keyframe_id IS NOT NULL THEN 1 ELSE 0 END) AS keyframe_count,
          SUM(keyframe_bytes) AS total_bytes
        FROM timeline_entries
        GROUP BY LOWER(app_name)
        ORDER BY entry_count DESC, app_name ASC
      `).all()

      return {
        entryCount: Number(summary?.entry_count ?? 0),
        keyframeCount: Number(summary?.keyframe_count ?? 0),
        dbBytes: usage.dbBytes,
        keyframeBytes: usage.keyframeBytes,
        totalBytes: usage.totalBytes,
        retentionDays: currentRetentionDays,
        maxBytes: currentMaxBytes,
        oldestCapturedAt: summary?.oldest_at ? String(summary.oldest_at) : null,
        newestCapturedAt: summary?.newest_at ? String(summary.newest_at) : null,
        apps: appRows.map((row) => ({
          appName: String(row.app_name),
          appId: String(row.app_id),
          entryCount: Number(row.entry_count ?? 0),
          keyframeCount: Number(row.keyframe_count ?? 0),
          totalBytes: Number(row.total_bytes ?? 0),
        })),
      }
    })
  }

  async function enforceQuota(nowMs = nowFn()) {
    return lock.withLock(rootDir, () => enforceQuotaUnlocked(nowMs))
  }

  async function updateRetentionConfig({ retentionDays: nextDays, maxBytes: nextMaxBytes } = {}) {
    return lock.withLock(rootDir, async () => {
      assertOpen()
      if (typeof nextDays === 'number' && Number.isInteger(nextDays) && nextDays >= 1) {
        currentRetentionDays = nextDays
      }
      if (typeof nextMaxBytes === 'number' && Number.isSafeInteger(nextMaxBytes) && nextMaxBytes >= 1024) {
        currentMaxBytes = nextMaxBytes
      }
      return enforceQuotaUnlocked(nowFn())
    })
  }

  async function deleteByApp(appName) {
    return lock.withLock(rootDir, async () => {
      assertOpen()
      const target = typeof appName === 'string' ? appName.trim().toLowerCase() : ''
      if (!target) return { deletedEntries: 0, deletedKeyframes: 0 }
      const rows = db.prepare(`
        SELECT id, keyframe_file FROM timeline_entries
        WHERE LOWER(app_name) = ? OR LOWER(app_id) = ?
      `).all(target, target)
      const res = await deleteRowsAndKeyframes(rows)
      await cleanupOrphanKeyframes()
      if (res.deletedEntries > 0) await vacuumIfNeeded()
      return res
    })
  }

  async function deleteByTimeRange({ startTime, endTime, startTimeMs, endTimeMs } = {}) {
    return lock.withLock(rootDir, async () => {
      assertOpen()
      const startMs = typeof startTimeMs === 'number' && Number.isFinite(startTimeMs)
        ? Math.trunc(startTimeMs)
        : (typeof startTime === 'string' && startTime.trim() ? Date.parse(startTime.trim()) : undefined)
      const endMs = typeof endTimeMs === 'number' && Number.isFinite(endTimeMs)
        ? Math.trunc(endTimeMs)
        : (typeof endTime === 'string' && endTime.trim() ? Date.parse(endTime.trim()) : undefined)
      const clauses = []
      const params = []
      if (startMs !== undefined && Number.isFinite(startMs)) {
        clauses.push('captured_at_ms >= ?')
        params.push(startMs)
      }
      if (endMs !== undefined && Number.isFinite(endMs)) {
        clauses.push('captured_at_ms <= ?')
        params.push(endMs)
      }
      if (clauses.length === 0) return { deletedEntries: 0, deletedKeyframes: 0 }
      const rows = db.prepare(`
        SELECT id, keyframe_file FROM timeline_entries
        WHERE ${clauses.join(' AND ')}
      `).all(...params)
      const res = await deleteRowsAndKeyframes(rows)
      await cleanupOrphanKeyframes()
      if (res.deletedEntries > 0) await vacuumIfNeeded()
      return res
    })
  }

  async function clearAll() {
    return lock.withLock(rootDir, async () => {
      assertOpen()
      const rows = db.prepare('SELECT id, keyframe_file FROM timeline_entries').all()
      const res = await deleteRowsAndKeyframes(rows)
      const orphans = await cleanupOrphanKeyframes()
      await vacuumIfNeeded()
      return {
        deletedEntries: res.deletedEntries,
        deletedKeyframes: res.deletedKeyframes + orphans,
      }
    })
  }

  async function close() {
    return lock.withLock(rootDir, async () => {
      if (closed) return
      closed = true
      try {
        db.close()
      } catch {
        /* ignore double close */
      }
    })
  }

  return {
    rootDir,
    dbPath,
    keyframesDir,
    codecId: codec.codecId,
    ingestCapture,
    search,
    getKeyframe,
    getStats,
    enforceQuota,
    updateRetentionConfig,
    deleteByApp,
    deleteByTimeRange,
    clearAll,
    close,
  }
}
