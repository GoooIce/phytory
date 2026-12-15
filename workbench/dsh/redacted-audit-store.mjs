/**
 * Hardened `0o600` redacted atomic audit persistence shared across `workbench/dsh/`
 * host services (`canvas-title.mjs`, `card-interactive-view.mjs`,
 * `dynamic-skill-mounting.mjs`, and `mcp-pre-execute-guard.mjs`).
 *
 * Security invariants enforced uniformly for every write:
 *   1. Per-resolved-path promise serialization lock (`withAuditPathLock`) with tail cleanup.
 *   2. Symlink & file-type guard (`assertNoSymlinkAuditPath`) BEFORE `mkdir`, BEFORE `open`,
 *      AND right BEFORE `rename` (closing pre-rename symlink TOCTOU windows).
 *   3. Exclusive temp creation via `open(temp, 'wx', 0o600)` + explicit umask-proof
 *      `await handle.chmod(0o600)` + `await handle.sync()` + `close()` + atomic `rename()`
 *      + guaranteed temp cleanup in `finally`.
 */
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  HardenedLocalFsError,
  assertNoSymlinkFileTarget,
  atomicWriteFile,
  createSerialPathLock,
} from '../../packages/workbench-protocols/src/hardened-local-fs.mjs'
import { isPlainObject } from './host-utils.mjs'

const auditPathLock = createSerialPathLock({ normalizeAsPath: true })

function toPositiveInt(value, fallback, max = Number.MAX_SAFE_INTEGER) {
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed <= 0) return fallback
  return Math.min(parsed, max)
}

/**
 * Resolve an audit file path from explicit `config.auditFile` or
 * `<config.stateDir | PHYTORY_DATA_DIR | ~/.phytory/data>/<subDir>/<fileName>`.
 */
export function resolveDefaultAuditFilePath(config = {}, subDir, fileName) {
  if (typeof config?.auditFile === 'string' && config.auditFile.trim()) {
    return resolve(config.auditFile.trim())
  }
  const baseDir = resolve(
    config?.stateDir
    ?? process.env.PHYTORY_DATA_DIR
    ?? join(homedir(), '.phytory', 'data'),
  )
  return join(baseDir, subDir, fileName)
}

function mapAuditFsError(error) {
  if (error instanceof HardenedLocalFsError) {
    if (error.reason === 'symlink_parent' || error.reason === 'unsafe_parent') {
      return new Error('unsafe audit directory')
    }
    return new Error('unsafe audit file')
  }
  return error
}

/**
 * Serialize async operations targeting the same resolved audit file path.
 * Removes the lock entry once the last queued waiter settles.
 */
export async function withAuditPathLock(filePath, action) {
  return auditPathLock.withLock(filePath, action)
}

/**
 * Verify that neither the audit target file nor its parent directory
 * is a symbolic link or non-regular entry (when present on disk).
 */
export async function assertNoSymlinkAuditPath(filePath) {
  try {
    const checked = await assertNoSymlinkFileTarget(filePath)
    return checked.targetPath
  } catch (error) {
    throw mapAuditFsError(error)
  }
}

/**
 * Atomically write arbitrary text/Buffer content to `filePath` with strict `0o600`
 * permissions (umask-proof via `handle.chmod(0o600)`) and symlink checks before
 * `mkdir`, before `open`, and right before `rename`.
 */
export async function atomicWriteAudit0600(filePath, content, options = {}) {
  try {
    return await atomicWriteFile({
      filePath,
      content: Buffer.isBuffer(content) ? content : String(content),
      mode: 0o600,
      dirMode: 0o700,
      beforeRename: typeof options?.beforeRename === 'function' ? options.beforeRename : null,
    })
  } catch (error) {
    throw mapAuditFsError(error)
  }
}

/**
 * Atomically write a pretty-printed JSON payload to `filePath` with strict `0o600`
 * permissions and symlink TOCTOU guards.
 */
export async function atomicWriteJson0600(filePath, payload, options = {}) {
  return atomicWriteAudit0600(filePath, `${JSON.stringify(payload, null, 2)}\n`, options)
}

/**
 * Create a cached, per-path-locked redacted JSON summary ledger store
 * (used by `canvas-title.mjs` and `card-interactive-view.mjs`).
 */
export function createRedactedJsonLedgerStore({
  filePath,
  maxEvents = 200,
  createEmpty,
  normalize,
  sanitizeEvent,
  applyEvent,
  buildSummary,
  swallowWriteErrors = true,
  beforeRename = null,
}) {
  const resolvedPath = resolve(filePath)
  const boundedMaxEvents = toPositiveInt(maxEvents, 200, 10_000)
  let memoryCache = null

  async function loadUnsafe() {
    if (memoryCache) return memoryCache
    try {
      await assertNoSymlinkAuditPath(resolvedPath)
      const raw = await readFile(resolvedPath, 'utf8')
      memoryCache = normalize(JSON.parse(raw), boundedMaxEvents)
      return memoryCache
    } catch {
      memoryCache = createEmpty()
      return memoryCache
    }
  }

  return {
    filePath: resolvedPath,
    async record(rawEvent) {
      const event = sanitizeEvent(rawEvent)
      return withAuditPathLock(resolvedPath, async () => {
        const ledger = await loadUnsafe()
        applyEvent(ledger, event, boundedMaxEvents)
        if (Array.isArray(ledger.recentEvents) && ledger.recentEvents.length > boundedMaxEvents) {
          ledger.recentEvents = ledger.recentEvents.slice(-boundedMaxEvents)
        }
        try {
          await atomicWriteJson0600(resolvedPath, ledger, { beforeRename })
        } catch (error) {
          if (!swallowWriteErrors) throw error
          // Retain in-memory ledger; disk failure must never crash host routes.
        }
        return event
      })
    },
    async summary(limit = 50) {
      const boundedLimit = toPositiveInt(limit, 50, boundedMaxEvents)
      return withAuditPathLock(resolvedPath, async () => {
        const ledger = await loadUnsafe()
        return buildSummary(ledger, boundedLimit)
      })
    },
  }
}

/**
 * Create a per-path-locked bounded JSONL redacted audit store
 * (used by `dynamic-skill-mounting.mjs`).
 */
export function createRedactedJsonlAuditStore({
  filePath,
  maxEvents = 500,
  sanitizeEntry,
  swallowWriteErrors = true,
  beforeRename = null,
}) {
  const resolvedPath = resolve(filePath)
  const boundedMaxEvents = toPositiveInt(maxEvents, 500, 10_000)

  async function readLinesUnsafe() {
    try {
      await assertNoSymlinkAuditPath(resolvedPath)
      const raw = await readFile(resolvedPath, 'utf8')
      const lines = raw.split('\n').filter((line) => line.trim() !== '')
      const out = []
      for (const line of lines) {
        try {
          const parsed = JSON.parse(line)
          if (isPlainObject(parsed)) {
            out.push(sanitizeEntry(parsed))
          }
        } catch { /* drop corrupt line */ }
      }
      return out.slice(-boundedMaxEvents)
    } catch {
      return []
    }
  }

  return {
    filePath: resolvedPath,
    async append(rawEntry) {
      const entry = sanitizeEntry(rawEntry)
      return withAuditPathLock(resolvedPath, async () => {
        try {
          const existing = await readLinesUnsafe()
          existing.push(entry)
          const bounded = existing.slice(-boundedMaxEvents)
          const payload = bounded.map((item) => JSON.stringify(item)).join('\n') + (bounded.length > 0 ? '\n' : '')
          await atomicWriteAudit0600(resolvedPath, payload, { beforeRename })
        } catch (error) {
          if (!swallowWriteErrors) throw error
          // Strict fail-open: audit disk error must never block or fail host routing.
        }
        return entry
      })
    },
    async readRecent(limit = 50) {
      const boundedLimit = toPositiveInt(limit, 50, boundedMaxEvents)
      return withAuditPathLock(resolvedPath, async () => {
        const entries = await readLinesUnsafe()
        return entries.slice(-boundedLimit)
      })
    },
  }
}

/**
 * Append a single redacted record to a bounded `{ schemaVersion, entries: [...] }`
 * JSON audit file with per-path locking and strict `0o600` symlink-safe atomic write
 * (used by `mcp-pre-execute-guard.mjs`). Propagates symlink/disk errors to caller.
 */
export async function appendBoundedRedactedJsonAuditEntry({
  filePath,
  entry,
  maxEntries = 500,
  schemaVersion = 1,
  sanitizeEntry = null,
  beforeRename = null,
} = {}) {
  if (typeof filePath !== 'string' || !filePath.trim() || !isPlainObject(entry)) {
    return null
  }
  const cleanPath = resolve(filePath.trim())
  const boundedMax = toPositiveInt(maxEntries, 500, 10_000)
  const redacted = typeof sanitizeEntry === 'function' ? sanitizeEntry(entry) : { ...entry }

  await withAuditPathLock(cleanPath, async () => {
    await assertNoSymlinkAuditPath(cleanPath)
    let entries = []
    try {
      const raw = await readFile(cleanPath, 'utf8')
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed?.entries)) entries = parsed.entries
    } catch (err) {
      if (err?.code !== 'ENOENT') {
        entries = []
      }
    }
    entries.push(redacted)
    if (entries.length > boundedMax) {
      entries = entries.slice(-boundedMax)
    }
    await atomicWriteJson0600(cleanPath, { schemaVersion, entries }, { beforeRename })
  })
  return redacted
}
