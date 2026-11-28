/** Host-local persistence routes for ADR 0039 quasi-core workbench state. */
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, open, readFile, rename, stat, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import {
  HostRouteError,
  failHostRoute as fail,
  fence,
  safeService,
  sendJson as send,
  trustedHostSet,
} from './host-utils.mjs'
import {
  STAGING_MATERIAL_HOST_KINDS,
  WORKBENCH_STATE_RESOURCES,
  WORKBENCH_STATE_SCHEMA_VERSION as SCHEMA_VERSION,
  workbenchStateBasePath,
} from '../../packages/workbench-protocols/src/workbench-state-contract.mjs'

const MAX_JSON_BODY = 4 * 1024 * 1024
const MAX_STAGING_BODY = 12 * 1024 * 1024
const MATERIAL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/
const SAFE_BASENAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const locks = new Map()

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function assertSafeTree(root) {
  const stack = [root]
  while (stack.length > 0) {
    const cur = stack.pop()
    if (typeof cur === 'number' && !Number.isFinite(cur)) return false
    if (cur && typeof cur === 'object') {
      for (const [key, val] of Object.entries(cur)) {
        if (key === '__proto__' || key === 'prototype' || key === 'constructor') return false
        stack.push(val)
      }
    }
  }
  return true
}

async function withLock(key, action) {
  const prev = locks.get(key) ?? Promise.resolve()
  let release
  const done = new Promise(resolveDone => { release = resolveDone })
  const tail = prev.then(() => done)
  locks.set(key, tail)
  await prev
  try {
    return await action()
  } finally {
    release()
    if (locks.get(key) === tail) locks.delete(key)
  }
}

async function assertNoSymlinkPath(baseDir, relParts = []) {
  const baseStat = await lstat(baseDir).catch(error => (error?.code === 'ENOENT' ? null : Promise.reject(error)))
  if (baseStat) {
    if (baseStat.isSymbolicLink() || !baseStat.isDirectory()) fail(403, 'unsafe state directory')
  }
  let cur = baseDir
  for (let i = 0; i < relParts.length; i += 1) {
    const seg = relParts[i]
    const next = resolve(cur, seg)
    if (next !== cur + sep + seg) fail(403, 'invalid state path')
    const st = await lstat(next).catch(error => (error?.code === 'ENOENT' ? null : Promise.reject(error)))
    if (st) {
      if (st.isSymbolicLink()) fail(403, 'symlink rejected in state directory')
      if (i < relParts.length - 1 && !st.isDirectory()) fail(403, 'unsafe state directory entry')
      if (i === relParts.length - 1 && !st.isFile()) fail(403, 'state target is not a regular file')
    }
    cur = next
  }
  return cur
}

async function atomicWriteBytes(baseDir, relParts, bytes) {
  await assertNoSymlinkPath(baseDir, relParts)
  const target = resolve(baseDir, ...relParts)
  const parent = dirname(target)
  await mkdir(parent, { recursive: true, mode: 0o700 })
  const temporary = join(parent, `.${randomUUID()}.tmp`)
  let handle
  try {
    handle = await open(temporary, 'wx', 0o600)
    await handle.writeFile(bytes)
    await handle.sync()
    await handle.close()
    handle = undefined
    await rename(temporary, target)
    const dirHandle = await open(parent, 'r')
    try { await dirHandle.sync() } finally { await dirHandle.close() }
  } finally {
    if (handle) await handle.close().catch(() => {})
    await unlink(temporary).catch(() => {})
  }
}

async function readVersionedJson(baseDir, relParts, defaultPayload) {
  const parts = Array.isArray(relParts) ? relParts : [relParts]
  const filePath = await assertNoSymlinkPath(baseDir, parts)
  let raw
  try {
    raw = await readFile(filePath, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return { schemaVersion: SCHEMA_VERSION, ...structuredClone(defaultPayload) }
    throw error
  }
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    fail(500, 'CORRUPT_STATE_FILE')
  }
  if (!isPlainObject(parsed) || !assertSafeTree(parsed)) fail(500, 'CORRUPT_STATE_FILE')
  if (!Number.isInteger(parsed.schemaVersion) || parsed.schemaVersion < 1) fail(500, 'CORRUPT_STATE_FILE')
  if (parsed.schemaVersion > SCHEMA_VERSION) fail(409, 'UNSUPPORTED_SCHEMA_VERSION')
  return parsed
}

async function readJsonBody(req, maxBytes) {
  const contentLength = req.headers?.['content-length']
  if (contentLength && /^\d+$/.test(contentLength) && Number(contentLength) > maxBytes) {
    fail(413, 'request body too large')
  }
  let size = 0
  const chunks = []
  for await (const chunk of req) {
    const bytes = Buffer.from(chunk)
    size += bytes.length
    if (size > maxBytes) fail(413, 'request body too large')
    chunks.push(bytes)
  }
  let parsed
  try {
    parsed = JSON.parse(Buffer.concat(chunks, size).toString('utf8'))
  } catch {
    fail(400, 'invalid JSON')
  }
  if (!isPlainObject(parsed) || !assertSafeTree(parsed)) fail(400, 'JSON object required')
  if (parsed.schemaVersion !== undefined) {
    if (!Number.isInteger(parsed.schemaVersion) || parsed.schemaVersion < 1) fail(400, 'invalid schemaVersion')
    if (parsed.schemaVersion > SCHEMA_VERSION) fail(409, 'UNSUPPORTED_SCHEMA_VERSION')
  }
  return parsed
}

function validateMaterialId(raw) {
  if (typeof raw !== 'string' || !MATERIAL_ID_RE.test(raw) || raw.includes('..') || raw === 'index') {
    fail(400, 'invalid staging material id')
  }
  return raw
}

function decodePngPayload(body) {
  let base64 = ''
  if (typeof body.pngDataUrl === 'string') {
    const match = /^data:image\/png;base64,([A-Za-z0-9+/=\s]+)$/.exec(body.pngDataUrl)
    if (!match) fail(400, 'invalid pngDataUrl')
    base64 = match[1].replace(/\s+/g, '')
  } else if (typeof body.pngBase64 === 'string') {
    if (!/^[A-Za-z0-9+/=\s]+$/.test(body.pngBase64)) fail(400, 'invalid pngBase64')
    base64 = body.pngBase64.replace(/\s+/g, '')
  } else {
    fail(400, 'PNG payload required')
  }
  if (!base64) fail(400, 'empty PNG payload')
  const buf = Buffer.from(base64, 'base64')
  if (buf.length < PNG_MAGIC.length || !buf.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC)) {
    fail(400, 'invalid PNG signature')
  }
  return buf
}

export function createWorkbenchStateHandler(config = {}) {
  const prefix = workbenchStateBasePath(config.mountPrefix)
  const baseDir = resolve(
    config.stateDir
    ?? process.env.PHYTORY_DATA_DIR
    ?? join(homedir(), '.phytory', 'data'),
  )
  const trusted = trustedHostSet(config.trustedHosts)

  const jsonResources = {
    [WORKBENCH_STATE_RESOURCES.sessionAssociations]: {
      file: 'session-associations.json',
      defaultPayload: { associations: [], projects: [] },
      validate(body) {
        if (body.associations !== undefined && !Array.isArray(body.associations)) fail(400, 'associations must be an array')
        if (body.projects !== undefined && !Array.isArray(body.projects)) fail(400, 'projects must be an array')
        const out = { ...body }
        out.schemaVersion = SCHEMA_VERSION
        if (out.associations === undefined) out.associations = []
        return out
      },
    },
    [WORKBENCH_STATE_RESOURCES.workspaceBindings]: {
      file: 'workspace-bindings.json',
      defaultPayload: { bindings: {} },
      validate(body) {
        if (body.bindings !== undefined && !isPlainObject(body.bindings)) fail(400, 'bindings must be an object')
        return { ...body, schemaVersion: SCHEMA_VERSION, bindings: body.bindings ?? {} }
      },
    },
    [WORKBENCH_STATE_RESOURCES.roleLibrary]: {
      file: 'role-library.json',
      defaultPayload: { custom: [], hidden: [] },
      validate(body) {
        if (body.custom !== undefined && !Array.isArray(body.custom)) fail(400, 'custom must be an array')
        if (body.hidden !== undefined && !Array.isArray(body.hidden)) fail(400, 'hidden must be an array')
        return { ...body, schemaVersion: SCHEMA_VERSION, custom: body.custom ?? [], hidden: body.hidden ?? [] }
      },
    },
  }

  return async function workbenchState(req, res) {
    try {
      fence(req, trusted, { requireOriginForNonGet: true })
      let url
      try {
        url = new URL(req.url ?? '', 'http://localhost')
      } catch {
        fail(400, 'invalid request URL')
      }
      if (!url.pathname.startsWith(`${prefix}/`)) fail(404, 'not found')
      const tail = url.pathname.slice(prefix.length)

      if (Object.hasOwn(jsonResources, tail)) {
        const spec = jsonResources[tail]
        if (req.method === 'GET') {
          const doc = await withLock(join(baseDir, spec.file), () => readVersionedJson(baseDir, [spec.file], spec.defaultPayload))
          return send(res, 200, doc)
        }
        if (req.method === 'PUT') {
          const body = await readJsonBody(req, MAX_JSON_BODY)
          const next = spec.validate(body)
          await withLock(join(baseDir, spec.file), async () => {
            await readVersionedJson(baseDir, [spec.file], spec.defaultPayload)
            await atomicWriteBytes(baseDir, [spec.file], Buffer.from(JSON.stringify(next, null, 2) + '\n', 'utf8'))
          })
          return send(res, 200, next)
        }
        fail(405, 'method not allowed', { allow: 'GET, PUT' })
      }

      if (tail === WORKBENCH_STATE_RESOURCES.stagingMaterials) {
        const indexRel = ['staging-materials', 'index.json']
        const indexLock = join(baseDir, ...indexRel)
        if (req.method === 'GET') {
          const index = await withLock(indexLock, () => readVersionedJson(baseDir, indexRel, { items: [] }))
          return send(res, 200, { schemaVersion: SCHEMA_VERSION, items: Array.isArray(index.items) ? index.items : [] })
        }
        if (req.method === 'POST') {
          const body = await readJsonBody(req, MAX_STAGING_BODY)
          const id = body.id !== undefined ? validateMaterialId(body.id) : `mat-${randomUUID()}`
          const kind = body.kind === STAGING_MATERIAL_HOST_KINDS.png
            ? STAGING_MATERIAL_HOST_KINDS.png
            : (body.kind === STAGING_MATERIAL_HOST_KINDS.markdown || body.kind === 'md' || body.kind === undefined
              ? STAGING_MATERIAL_HOST_KINDS.markdown
              : null)
          if (!kind) fail(400, 'unsupported staging material kind')
          let bytes
          let fileName
          if (kind === STAGING_MATERIAL_HOST_KINDS.png) {
            bytes = decodePngPayload(body)
            fileName = `${id}.png`
          } else {
            if (typeof body.content !== 'string') fail(400, 'markdown content required')
            bytes = Buffer.from(body.content, 'utf8')
            fileName = `${id}.md`
          }
          const item = {
            id,
            kind,
            file: fileName,
            bytes: bytes.byteLength,
            createdAt: new Date().toISOString(),
            ...(typeof body.filename === 'string' && body.filename.trim() ? { filename: body.filename.trim() } : {}),
            ...(isPlainObject(body.provenance) ? { provenance: body.provenance } : {}),
            ...(isPlainObject(body.metadata) ? { metadata: body.metadata } : {}),
          }
          await withLock(indexLock, async () => {
            const current = await readVersionedJson(baseDir, indexRel, { items: [] })
            const existingItems = Array.isArray(current.items) ? current.items : []
            const previous = existingItems.find(entry => entry && entry.id === id)
            await atomicWriteBytes(baseDir, ['staging-materials', fileName], bytes)
            if (previous && typeof previous.file === 'string' && previous.file !== fileName
              && SAFE_BASENAME_RE.test(previous.file) && !previous.file.includes('..')) {
              const oldTarget = await assertNoSymlinkPath(baseDir, ['staging-materials', previous.file])
              await unlink(oldTarget).catch(error => {
                if (error?.code !== 'ENOENT') throw error
              })
            }
            const filtered = existingItems.filter(entry => entry && entry.id !== id)
            filtered.push(item)
            await atomicWriteBytes(
              baseDir,
              indexRel,
              Buffer.from(JSON.stringify({ schemaVersion: SCHEMA_VERSION, items: filtered }, null, 2) + '\n', 'utf8'),
            )
          })
          return send(res, 201, { schemaVersion: SCHEMA_VERSION, item })
        }
        fail(405, 'method not allowed', { allow: 'GET, POST' })
      }

      const itemMatch = /^\/staging-materials\/([^/]+)$/.exec(tail)
      if (itemMatch) {
        let decodedId
        try {
          decodedId = decodeURIComponent(itemMatch[1])
        } catch {
          fail(400, 'invalid staging material id')
        }
        const id = validateMaterialId(decodedId)
        const indexRel = ['staging-materials', 'index.json']
        const indexLock = join(baseDir, ...indexRel)
        if (req.method === 'GET') {
          const result = await withLock(indexLock, async () => {
            const current = await readVersionedJson(baseDir, indexRel, { items: [] })
            const item = (Array.isArray(current.items) ? current.items : []).find(entry => entry?.id === id)
            if (!item || typeof item.file !== 'string' || !SAFE_BASENAME_RE.test(item.file) || item.file.includes('..')) {
              fail(404, 'staging material not found')
            }
            const filePath = await assertNoSymlinkPath(baseDir, ['staging-materials', item.file])
            const buf = await readFile(filePath).catch(error => {
              if (error?.code === 'ENOENT') fail(404, 'staging material file missing')
              throw error
            })
            if (item.kind === STAGING_MATERIAL_HOST_KINDS.png) {
              return { schemaVersion: SCHEMA_VERSION, item, pngBase64: buf.toString('base64') }
            }
            return { schemaVersion: SCHEMA_VERSION, item, content: buf.toString('utf8') }
          })
          return send(res, 200, result)
        }
        if (req.method === 'DELETE') {
          await withLock(indexLock, async () => {
            const current = await readVersionedJson(baseDir, indexRel, { items: [] })
            const items = Array.isArray(current.items) ? current.items : []
            const item = items.find(entry => entry?.id === id)
            if (!item) fail(404, 'staging material not found')
            if (typeof item.file === 'string' && SAFE_BASENAME_RE.test(item.file) && !item.file.includes('..')) {
              const target = await assertNoSymlinkPath(baseDir, ['staging-materials', item.file])
              await unlink(target).catch(error => {
                if (error?.code !== 'ENOENT') throw error
              })
            }
            const nextItems = items.filter(entry => entry?.id !== id)
            await atomicWriteBytes(
              baseDir,
              indexRel,
              Buffer.from(JSON.stringify({ schemaVersion: SCHEMA_VERSION, items: nextItems }, null, 2) + '\n', 'utf8'),
            )
          })
          return send(res, 200, { schemaVersion: SCHEMA_VERSION, deleted: true, id })
        }
        fail(405, 'method not allowed', { allow: 'GET, DELETE' })
      }

      fail(404, 'not found')
    } catch (error) {
      if (error instanceof HostRouteError) {
        return send(res, error.status, { error: error.message }, error.headers)
      }
      return send(res, 500, { error: 'workbench state unavailable' })
    }
  }
}

export function registerWorkbenchState(ctx, config = {}) {
  const webServer = safeService(ctx, 'webServer')
  if (!webServer || typeof webServer.register !== 'function') {
    return () => {}
  }
  const prefix = workbenchStateBasePath(config.mountPrefix)
  const handler = createWorkbenchStateHandler(config)
  if (typeof ctx?.effect === 'function') {
    return ctx.effect(() => webServer.register({ kind: 'prefix', path: prefix, handler }), 'workbench state persistence')
  }
  return webServer.register({ kind: 'prefix', path: prefix, handler })
}
