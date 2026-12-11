/**
 * Rebuildable derived SQLite index (`.phytory/runtime/index.sqlite`).
 *
 * Uses Node's built-in `node:sqlite` (`DatabaseSync`) with zero third-party dependencies.
 * The index is strictly a disposable acceleration cache: deleting `.phytory/runtime/index.sqlite`
 * or the entire `.phytory/runtime/` directory triggers a 100% deterministic rebuild from the
 * Markdown truth files under `.phytory/`.
 */
import { existsSync } from 'node:fs'
import { mkdir, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  PHYTORY_WORK_SCHEMA_VERSION,
  computeAttentionIds,
  computeBlockedMap,
  computeFrontierIds,
  deriveDependencyEdges,
} from '../../packages/workbench-protocols/src/phytory-work-contract.mjs'
import { listExecutionLeases, reclaimExpiredLeases } from './phytory-locks.mjs'
import { scanPhytoryTruth, withSerialLock } from './phytory-store.mjs'

const INDEX_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS index_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS work_items (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  domain TEXT NOT NULL,
  title TEXT NOT NULL,
  state TEXT NOT NULL,
  relative_path TEXT NOT NULL,
  parent_id TEXT,
  parent_slug TEXT,
  claimed_by TEXT,
  claimed_at TEXT,
  blocked_by_json TEXT NOT NULL,
  derived_blockers_json TEXT NOT NULL,
  is_blocked INTEGER NOT NULL,
  is_frontier INTEGER NOT NULL,
  is_attention INTEGER NOT NULL,
  extensions_json TEXT NOT NULL,
  record_json TEXT NOT NULL,
  etag TEXT NOT NULL,
  mtime_ms REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS dependency_edges (
  id TEXT PRIMARY KEY,
  from_id TEXT NOT NULL,
  to_id TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS wiki_pages (
  slug TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  relative_path TEXT NOT NULL,
  status TEXT NOT NULL,
  derived_stale INTEGER NOT NULL,
  stale_reasons_json TEXT NOT NULL,
  anchors_json TEXT NOT NULL,
  record_json TEXT NOT NULL,
  etag TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS artifacts (
  id TEXT PRIMARY KEY,
  category TEXT NOT NULL,
  pack_id TEXT,
  title TEXT NOT NULL,
  relative_path TEXT NOT NULL,
  work_item_ids_json TEXT NOT NULL,
  mtime_ms REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS parse_errors (
  relative_path TEXT PRIMARY KEY,
  file_name TEXT NOT NULL,
  line INTEGER NOT NULL,
  message TEXT NOT NULL,
  raw_preview TEXT NOT NULL
);
`

export function deriveSnapshotFromTruth(workspaceId, truth, leaseState, revision = 1) {
  const workItemsById = Object.fromEntries(truth.workItems.map(item => [item.id, item]))
  const dependencyEdges = deriveDependencyEdges(truth.workItems)
  const blockedMap = computeBlockedMap(workItemsById, dependencyEdges)
  const frontierIds = computeFrontierIds(workItemsById, blockedMap)
  const attentionIds = computeAttentionIds(workItemsById)

  return {
    schemaVersion: PHYTORY_WORK_SCHEMA_VERSION,
    workspaceId,
    workspacePath: truth.workspacePath,
    initialized: truth.initialized,
    isGitRepo: truth.isGitRepo,
    gitHead: truth.gitHead,
    hasGlossary: truth.hasGlossary,
    hasAdrDir: truth.hasAdrDir,
    revision,
    workItems: truth.workItems,
    dependencyEdges,
    blockedMap,
    frontierIds,
    attentionIds,
    wikiPages: truth.wikiPages,
    artifacts: truth.artifacts,
    outOfScope: truth.outOfScope,
    parseErrors: truth.parseErrors,
    activeLeases: leaseState?.activeLeases ?? {},
    recoverableIds: leaseState?.recoverableIds ?? [],
  }
}

function writeDerivedSqlite(dbPath, snapshot) {
  const db = new DatabaseSync(dbPath)
  try {
    db.exec('PRAGMA journal_mode = WAL;')
    db.exec(INDEX_SCHEMA_SQL)
    db.exec('BEGIN;')
    try {
      db.exec('DELETE FROM index_meta;')
      db.exec('DELETE FROM work_items;')
      db.exec('DELETE FROM dependency_edges;')
      db.exec('DELETE FROM wiki_pages;')
      db.exec('DELETE FROM artifacts;')
      db.exec('DELETE FROM parse_errors;')

      const insertMeta = db.prepare('INSERT INTO index_meta (key, value) VALUES (?, ?)')
      insertMeta.run('schema_version', String(PHYTORY_WORK_SCHEMA_VERSION))
      insertMeta.run('workspace_id', snapshot.workspaceId)
      insertMeta.run('revision', String(snapshot.revision))
      insertMeta.run('is_git_repo', snapshot.isGitRepo ? '1' : '0')
      insertMeta.run('git_head', snapshot.gitHead ?? '')
      insertMeta.run('rebuilt_at', new Date().toISOString())

      const frontierSet = new Set(snapshot.frontierIds)
      const attentionSet = new Set(snapshot.attentionIds)
      const insertItem = db.prepare(`
        INSERT INTO work_items (
          id, kind, domain, title, state, relative_path, parent_id, parent_slug,
          claimed_by, claimed_at, blocked_by_json, derived_blockers_json,
          is_blocked, is_frontier, is_attention, extensions_json, record_json, etag, mtime_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      for (const item of snapshot.workItems) {
        const derivedBlockers = snapshot.blockedMap[item.id] ?? []
        insertItem.run(
          item.id,
          item.kind,
          item.domain,
          item.title,
          item.state,
          item.relativePath,
          item.parentId ?? null,
          item.parentSlug ?? null,
          item.claimedBy ?? null,
          item.claimedAt ?? null,
          JSON.stringify(item.blockedBy ?? []),
          JSON.stringify(derivedBlockers),
          derivedBlockers.length > 0 ? 1 : 0,
          frontierSet.has(item.id) ? 1 : 0,
          attentionSet.has(item.id) ? 1 : 0,
          JSON.stringify(item.extensions ?? {}),
          JSON.stringify(item),
          item.etag,
          item.mtimeMs,
        )
      }

      const insertEdge = db.prepare('INSERT INTO dependency_edges (id, from_id, to_id) VALUES (?, ?, ?)')
      for (const edge of snapshot.dependencyEdges) {
        insertEdge.run(edge.id, edge.from, edge.to)
      }

      const insertWiki = db.prepare(`
        INSERT INTO wiki_pages (
          slug, title, relative_path, status, derived_stale, stale_reasons_json, anchors_json, record_json, etag
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      for (const page of snapshot.wikiPages) {
        insertWiki.run(
          page.slug,
          page.title,
          page.relativePath,
          page.status,
          page.derivedStale ? 1 : 0,
          JSON.stringify(page.staleReasons ?? []),
          JSON.stringify(page.anchors ?? {}),
          JSON.stringify(page),
          page.etag,
        )
      }

      const insertArtifact = db.prepare(`
        INSERT INTO artifacts (id, category, pack_id, title, relative_path, work_item_ids_json, mtime_ms)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `)
      for (const art of snapshot.artifacts) {
        insertArtifact.run(
          art.id,
          art.category,
          art.packId ?? null,
          art.title,
          art.relativePath,
          JSON.stringify(art.workItemIds ?? []),
          art.mtimeMs,
        )
      }

      const insertErr = db.prepare(`
        INSERT INTO parse_errors (relative_path, file_name, line, message, raw_preview)
        VALUES (?, ?, ?, ?, ?)
      `)
      for (const err of snapshot.parseErrors) {
        insertErr.run(err.relativePath, err.fileName, err.line, err.message, err.rawPreview)
      }

      db.exec('COMMIT;')
    } catch (error) {
      db.exec('ROLLBACK;')
      throw error
    }
  } finally {
    db.close()
  }
}

/**
 * Read the last persisted monotonic `revision` from `.phytory/runtime/index.sqlite`
 * strictly read-only (never creates directories or database files). Returns `0` when
 * the index does not exist or cannot be read.
 */
export function readPersistedIndexRevision(workspaceRoot) {
  if (typeof workspaceRoot !== 'string' || !workspaceRoot.trim()) return 0
  const dbPath = join(workspaceRoot, '.phytory', 'runtime', 'index.sqlite')
  if (!existsSync(dbPath)) return 0
  let db = null
  try {
    db = new DatabaseSync(dbPath, { readOnly: true })
    const row = db.prepare("SELECT value FROM index_meta WHERE key = 'revision'").get()
    const parsed = Number.parseInt(String(row?.value ?? ''), 10)
    return Number.isInteger(parsed) && parsed > 0 ? parsed : 0
  } catch {
    return 0
  } finally {
    try {
      db?.close()
    } catch {
      // Ignore close error on malformed or missing DB
    }
  }
}

/**
 * Persist an already-derived snapshot into `.phytory/runtime/index.sqlite` under the
 * per-workspace index serial lock. Automatically recreates `.phytory/runtime/` if deleted.
 */
export async function persistPhytorySnapshotIndex(workspaceReal, snapshot) {
  if (!snapshot?.initialized) return snapshot
  return withSerialLock(`index:${workspaceReal}`, async () => {
    const runtimeDir = join(workspaceReal, '.phytory', 'runtime')
    await mkdir(runtimeDir, { recursive: true, mode: 0o755 })
    await mkdir(join(runtimeDir, 'locks'), { recursive: true, mode: 0o755 })

    const dbPath = join(runtimeDir, 'index.sqlite')
    try {
      writeDerivedSqlite(dbPath, snapshot)
    } catch {
      // If an older or corrupt sqlite file exists, remove and rebuild cleanly from truth.
      await unlink(dbPath).catch(() => {})
      await unlink(`${dbPath}-wal`).catch(() => {})
      await unlink(`${dbPath}-shm`).catch(() => {})
      writeDerivedSqlite(dbPath, snapshot)
    }
    return snapshot
  })
}

/**
 * Rebuild `.phytory/runtime/index.sqlite` deterministically from disk truth files.
 * Automatically recreates `.phytory/runtime/` if it was deleted.
 */
export async function rebuildPhytoryIndex(
  workspaceRoot,
  workspaceId,
  {
    revision = 1,
    reclaimLeases = true,
    hostInstanceId = 'host-default',
    now = () => Date.now(),
    isSessionAlive = () => false,
    truth: preloadedTruth = null,
    leaseState: preloadedLeaseState = null,
  } = {},
) {
  const truth = preloadedTruth ?? await scanPhytoryTruth(workspaceRoot)
  if (!truth.initialized) {
    return deriveSnapshotFromTruth(workspaceId, truth, { activeLeases: {}, recoverableIds: [] }, revision)
  }

  return withSerialLock(`index:${truth.workspacePath}`, async () => {
    const runtimeDir = join(truth.workspacePath, '.phytory', 'runtime')
    await mkdir(runtimeDir, { recursive: true, mode: 0o755 })
    await mkdir(join(runtimeDir, 'locks'), { recursive: true, mode: 0o755 })

    const leaseState = preloadedLeaseState ?? (reclaimLeases
      ? await reclaimExpiredLeases(truth.workspacePath, { hostInstanceId, now, isSessionAlive })
      : await listExecutionLeases(truth.workspacePath))

    const snapshot = deriveSnapshotFromTruth(workspaceId, truth, leaseState, revision)
    const dbPath = join(runtimeDir, 'index.sqlite')

    try {
      writeDerivedSqlite(dbPath, snapshot)
    } catch {
      // If an older or corrupt sqlite file exists, remove and rebuild cleanly from truth.
      await unlink(dbPath).catch(() => {})
      await unlink(`${dbPath}-wal`).catch(() => {})
      await unlink(`${dbPath}-shm`).catch(() => {})
      writeDerivedSqlite(dbPath, snapshot)
    }
    return snapshot
  })
}
