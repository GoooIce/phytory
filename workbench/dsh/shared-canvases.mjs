/** Protected, opt-in shared canvas snapshot store. */
import { randomUUID } from 'node:crypto'
import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'

export const SHARED_CANVASES_PATH = '/api/workbench/canvases'
export const SHARED_CANVASES_WRITE_PATH = '/api/workbench/canvases/commit'
const CATALOG = 'thoughtdag:projects'
const PROJECT = 'thoughtdag:project:'
const MAX_BODY = 16 * 1024 * 1024
const locks = new Map()
const response = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
})
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const exact = (value, keys) => object(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))
const safeId = value => typeof value === 'string' && value.length > 0 && !/[^a-zA-Z0-9_-]/.test(value) && !['__proto__', 'prototype', 'constructor'].includes(value)
const revision = value => Number.isSafeInteger(value) && value >= 0

// Never interpret arbitrary fields as paths. Reject keys that become dangerous
// if a consumer later merges an otherwise preserved graph or catalog object.
function safeTree(root) {
  const pending = [root]
  while (pending.length) {
    const value = pending.pop()
    if (typeof value === 'number' && !Number.isFinite(value)) return false
    if (value && typeof value === 'object') {
      for (const [key, child] of Object.entries(value)) {
        if (key === '__proto__' || key === 'prototype' || key === 'constructor') return false
        pending.push(child)
      }
    }
  }
  return true
}
function decode(value) {
  if (typeof value !== 'string') return value
  return JSON.parse(value)
}
function validValues(values) {
  if (!object(values) || !safeTree(values)) return false
  const keys = Object.keys(values)
  if (keys.length === 0) return true
  if (!Object.hasOwn(values, CATALOG)) return false
  try {
    const catalog = decode(values[CATALOG])
    if (!safeTree(catalog)) return false
    const entries = Array.isArray(catalog) ? catalog : object(catalog) ? catalog.projects : null
    if (!Array.isArray(entries)) return false
    const ids = new Set()
    for (const entry of entries) {
      if (!object(entry) || !safeId(entry.id) || ids.has(entry.id)) return false
      ids.add(entry.id)
    }
    if (keys.length !== ids.size + 1) return false
    for (const key of keys) {
      if (key === CATALOG) continue
      if (!key.startsWith(PROJECT) || !safeId(key.slice(PROJECT.length)) || !ids.has(key.slice(PROJECT.length))) return false
      const graph = decode(values[key])
      if (!object(graph) || !safeTree(graph)) return false
      const state = object(graph.state) ? graph.state : graph
      if (!Array.isArray(state.nodes) || (Object.hasOwn(state, 'edges') && !Array.isArray(state.edges))) return false
    }
    return true
  } catch { return false }
}

async function locked(file, action) {
  const previous = locks.get(file) ?? Promise.resolve()
  let release
  const done = new Promise(resolveDone => { release = resolveDone })
  const tail = previous.then(() => done)
  locks.set(file, tail)
  await previous
  try { return await action() } finally {
    release()
    if (locks.get(file) === tail) locks.delete(file)
  }
}

// The JSON file is replaced by rename, so its inode cannot be used as a lock.
// All cooperating hosts instead hold a SQLite write transaction on a stable
// sidecar until the JSON update has been synced and renamed.
async function withFileLock(file, action) {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 })
  const lockFile = `${file}.lock.sqlite`
  try {
    const created = await open(lockFile, 'wx', 0o600)
    await created.close()
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
  }
  const db = new DatabaseSync(lockFile)
  let transaction = false
  try {
    db.exec('PRAGMA busy_timeout=5000')
    db.exec('BEGIN IMMEDIATE')
    transaction = true
    const result = await action()
    db.exec('COMMIT')
    transaction = false
    return result
  } catch (error) {
    if (transaction) {
      try { db.exec('ROLLBACK') } catch { /* retain the original failure */ }
    }
    throw error
  } finally { db.close() }
}
async function readSnapshot(file) {
  let raw
  try { raw = await readFile(file) } catch (error) {
    if (error.code === 'ENOENT') return { enabled: true, revision: 0, values: {} }
    throw error
  }
  const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw))
  if (!exact(data, ['schemaVersion', 'revision', 'values']) || data.schemaVersion !== 1 || !revision(data.revision) || !validValues(data.values)) throw new Error('CORRUPT')
  return { enabled: true, revision: data.revision, values: data.values }
}
async function writeSnapshot(file, snapshot) {
  const parent = dirname(file)
  await mkdir(parent, { recursive: true, mode: 0o700 })
  const temporary = join(parent, `.${randomUUID()}.tmp`)
  let handle
  try {
    handle = await open(temporary, 'wx', 0o600)
    await handle.writeFile(JSON.stringify({ schemaVersion: 1, revision: snapshot.revision, values: snapshot.values }))
    await handle.sync()
    await handle.close()
    handle = undefined
    await rename(temporary, file)
    const directory = await open(parent, 'r')
    try { await directory.sync() } finally { await directory.close() }
  } finally {
    if (handle) await handle.close().catch(() => {})
    await unlink(temporary).catch(() => {})
  }
}
async function readBody(request) {
  const length = request.headers.get('content-length')
  if (length && /^\d+$/.test(length) && Number(length) > MAX_BODY) return { tooLarge: true }
  if (!request.body) return { raw: '' }
  const reader = request.body.getReader()
  const chunks = []
  let size = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > MAX_BODY) {
        await reader.cancel().catch(() => {})
        return { tooLarge: true }
      }
      chunks.push(value)
    }
  } finally { reader.releaseLock() }
  return { raw: new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size)) }
}

function defaultSharedCanvasFile() {
  if (process.env.PHYTORY_DATA_DIR) {
    return join(process.env.PHYTORY_DATA_DIR, 'canvases', 'workbench.json')
  }
  return join(homedir(), '.phytory', 'data', 'canvases', 'workbench.json')
}

export function createSharedCanvasesHandler({ file = defaultSharedCanvasFile(), enabled = true } = {}) {
  const path = resolve(file)
  return async request => {
    if (request.method === 'GET') {
      if (!enabled) return response({ enabled: false })
      try {
        const current = await locked(path, () => readSnapshot(path))
        const etag = `"canvas-r${current.revision}"`
        if (request.headers.get('if-none-match') === etag) return new Response(null, { status: 304, headers: { etag, 'cache-control': 'no-store' } })
        const result = response(current)
        result.headers.set('etag', etag)
        return result
      }
      catch { return response({ error: 'CANVAS_STORE_UNAVAILABLE' }, 503) }
    }
    if (request.method !== 'POST' || !enabled) return response({ error: 'METHOD_NOT_ALLOWED' }, 405)
    let input
    try {
      const body = await readBody(request)
      if (body.tooLarge) return response({ error: 'BODY_TOO_LARGE' }, 413)
      input = JSON.parse(body.raw)
      if (!exact(input, ['baseRevision', 'values']) || !revision(input.baseRevision) || !validValues(input.values)) return response({ error: 'INVALID_REQUEST' }, 400)
    } catch { return response({ error: 'INVALID_REQUEST' }, 400) }
    try {
      return await locked(path, () => withFileLock(path, async () => {
        const current = await readSnapshot(path)
        if (isDeepStrictEqual(current.values, input.values)) return response(current)
        if (current.revision !== input.baseRevision) return response({ error: 'CANVAS_REVISION_CONFLICT', snapshot: current }, 409)
        if (current.revision === Number.MAX_SAFE_INTEGER) throw new Error('REVISION_EXHAUSTED')
        const next = { enabled: true, revision: current.revision + 1, values: input.values }
        await writeSnapshot(path, next)
        return response(next)
      }))
    } catch { return response({ error: 'CANVAS_STORE_UNAVAILABLE' }, 503) }
  }
}

export function registerSharedCanvases(ctx, config = {}) {
  const enabled = config.sharedCanvases === true || config.desktopPersistence === true || process.env.PHYTORY_DESKTOP_HOST === '1'
  const file = config.sharedCanvasFile ?? (config.stateDir ? join(config.stateDir, 'canvases', 'workbench.json') : undefined)
  ctx.inject(['connection'], scope => {
    const handler = createSharedCanvasesHandler({ file, enabled })
    scope.effect(() => scope.connection.fetch.register({ path: SHARED_CANVASES_PATH, methods: ['GET'], requestBody: 'buffered', fetch: handler }), 'shared canvases: protected snapshot read')
    scope.effect(() => scope.connection.fetch.register({ path: SHARED_CANVASES_WRITE_PATH, methods: ['POST'], requestBody: 'streaming', fetch: handler }), 'shared canvases: protected snapshot write')
  })
}
