/** Host-local persistence routes for ADR 0039 quasi-core workbench state. */
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, realpath, stat, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import {
  HardenedLocalFsError,
  SYMLINK_POLICIES,
  atomicWriteFile,
  createSerialPathLock,
  resolveConfinedPath,
} from '../../packages/workbench-protocols/src/hardened-local-fs.mjs'
import {
  HostRouteError,
  failHostRoute as fail,
  fence,
  readJsonBody as readHostJsonBody,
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
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/
const DEFAULT_WORKSPACE_NAME = 'default'
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const stateLock = createSerialPathLock()

function expandHomeDir(rawPath, homePath) {
  const trimmed = rawPath.trim()
  if (trimmed === '~') return homePath
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return join(homePath, trimmed.slice(2))
  }
  return trimmed
}

function validateWorkspaceFolderName(rawName) {
  if (typeof rawName !== 'string') fail(400, '工作区名称必须是字符串')
  const trimmed = rawName.trim()
  if (!trimmed || trimmed.length > 120) fail(400, '工作区名称不能为空且不能超过 120 个字符')
  if (CONTROL_CHAR_RE.test(trimmed) || trimmed === '.' || trimmed === '..' || /[/\\:]/.test(trimmed)) {
    fail(400, '工作区名称不能包含路径分隔符或非法字符')
  }
  return trimmed
}

function resolveWorkspaceTargetDir(body, defaultParentDir, homePath) {
  const rawFullPath = typeof body.path === 'string' && body.path.trim() ? body.path.trim() : ''
  let candidate
  if (rawFullPath) {
    if (CONTROL_CHAR_RE.test(rawFullPath)) fail(400, '工作区路径包含非法控制字符')
    const expanded = expandHomeDir(rawFullPath, homePath)
    if (!isAbsolute(expanded)) fail(400, '工作区路径必须是绝对路径')
    candidate = resolve(expanded)
  } else {
    const rawParent = typeof body.parentDir === 'string' && body.parentDir.trim()
      ? body.parentDir.trim()
      : defaultParentDir
    if (CONTROL_CHAR_RE.test(rawParent)) fail(400, '父目录路径包含非法控制字符')
    const expandedParent = expandHomeDir(rawParent, homePath)
    if (!isAbsolute(expandedParent)) fail(400, '父目录必须是绝对路径')
    const parentResolved = resolve(expandedParent)
    const folderName = validateWorkspaceFolderName(body.name ?? DEFAULT_WORKSPACE_NAME)
    candidate = resolve(parentResolved, folderName)
    if (dirname(candidate) !== parentResolved) {
      fail(400, '工作区目录超出了指定的父目录范围')
    }
  }
  if (dirname(candidate) === candidate) {
    fail(400, '不能直接使用文件系统根目录作为工作区')
  }
  return candidate
}

async function ensureLocalWorkspaceDirectory(targetDir) {
  const existing = await lstat(targetDir).catch(error => (error?.code === 'ENOENT' ? null : Promise.reject(error)))
  if (existing) {
    if (existing.isSymbolicLink()) fail(400, '目标路径是符号链接，请直接选择真实目录')
    if (!existing.isDirectory()) fail(400, '目标路径已存在且不是目录')
    return { ok: true, path: targetDir, existed: true, name: basename(targetDir) }
  }
  // Walk up to nearest existing ancestor and reject non-directory or symlink targets along the way.
  let probe = dirname(targetDir)
  while (probe && dirname(probe) !== probe) {
    const st = await lstat(probe).catch(error => (error?.code === 'ENOENT' ? null : Promise.reject(error)))
    if (st) {
      if (st.isSymbolicLink()) fail(400, '上级路径包含符号链接，请选择真实本地目录')
      if (!st.isDirectory()) fail(400, '上级路径不是目录，无法创建工作区')
      break
    }
    probe = dirname(probe)
  }
  await mkdir(targetDir, { recursive: true })
  return { ok: true, path: targetDir, existed: false, name: basename(targetDir) }
}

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
  return stateLock.withLock(key, action)
}

async function resolveStateBaseDir(baseDir) {
  const resolvedInput = resolve(baseDir)
  if (dirname(resolvedInput) === resolvedInput) {
    fail(403, 'unsafe state path')
  }
  let existing = null
  try {
    existing = await lstat(resolvedInput)
  } catch (error) {
    if (error?.code !== 'ENOENT') fail(403, 'unsafe state path')
  }
  if (existing) {
    if (existing.isSymbolicLink() || !existing.isDirectory()) {
      fail(403, 'unsafe state path')
    }
    let realBase
    try {
      realBase = await realpath(resolvedInput)
    } catch {
      fail(403, 'unsafe state path')
    }
    if (dirname(realBase) === realBase) fail(403, 'unsafe state path')
    return realBase
  }

  // `baseDir` is host-configured and does not exist yet (e.g. `--state-dir /tmp/phytory-verify-*-state`
  // on macOS where `/tmp` -> `/private/tmp`). Canonicalize its nearest existing ancestor so hardened
  // confined-path checks enforce `REJECT_ALL` strictly inside `baseDir` without rejecting OS-level
  // symlinked roots like `/tmp` or `/var`.
  const missingSegments = []
  let probe = resolvedInput
  let ancestorReal = null
  while (probe && dirname(probe) !== probe) {
    const parent = dirname(probe)
    missingSegments.unshift(basename(probe))
    let parentStat = null
    try {
      parentStat = await lstat(parent)
    } catch (error) {
      if (error?.code !== 'ENOENT') fail(403, 'unsafe state path')
    }
    if (parentStat) {
      try {
        ancestorReal = await realpath(parent)
      } catch {
        fail(403, 'unsafe state path')
      }
      const targetStat = await stat(ancestorReal).catch(() => null)
      if (!targetStat || !targetStat.isDirectory()) {
        fail(403, 'unsafe state path')
      }
      break
    }
    probe = parent
  }
  const effectiveBase = ancestorReal ? resolve(ancestorReal, ...missingSegments) : resolvedInput
  if (dirname(effectiveBase) === effectiveBase) {
    fail(403, 'unsafe state path')
  }
  return effectiveBase
}

async function resolveStateFilePath(baseDir, relParts = []) {
  const effectiveBaseDir = await resolveStateBaseDir(baseDir)
  const resolved = await resolveConfinedPath({
    rootDir: effectiveBaseDir,
    segments: relParts,
    symlinkPolicy: SYMLINK_POLICIES.REJECT_ALL,
    expect: 'file',
    allowMissing: true,
    allowMissingRoot: true,
  })
  if (!resolved.ok) {
    fail(403, 'unsafe state path')
  }
  return resolved.targetPath
}

async function atomicWriteStateBytes(baseDir, relParts, bytes) {
  const effectiveBaseDir = await resolveStateBaseDir(baseDir)
  try {
    await atomicWriteFile({
      rootDir: effectiveBaseDir,
      segments: relParts,
      content: bytes,
      mode: 0o600,
      dirMode: 0o700,
      syncDir: true,
      allowMissingRoot: true,
    })
  } catch (error) {
    if (error instanceof HardenedLocalFsError) {
      fail(error.status, error.message)
    }
    throw error
  }
}

async function readVersionedJson(baseDir, relParts, defaultPayload) {
  const parts = Array.isArray(relParts) ? relParts : [relParts]
  const filePath = await resolveStateFilePath(baseDir, parts)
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
  const parsed = await readHostJsonBody(req, {
    maxBytes,
    allowEmpty: false,
    messages: {
      tooLarge: 'request body too large',
      invalidJson: 'invalid JSON',
      objectRequired: 'JSON object required',
    },
  })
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
  const homePath = resolve(config.homeDir ?? homedir())
  const defaultWorkspaceParentDir = resolve(
    config.defaultWorkspaceParentDir
    ?? join(homePath, 'Phytory'),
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
    [WORKBENCH_STATE_RESOURCES.workspaceOnboarding]: {
      file: 'workspace-onboarding.json',
      defaultPayload: { defaultWorkspaceId: null, onboardingDismissed: false },
      validate(body) {
        const defaultWorkspaceId = body.defaultWorkspaceId === undefined || body.defaultWorkspaceId === null
          ? null
          : (typeof body.defaultWorkspaceId === 'string'
            ? (body.defaultWorkspaceId.trim() || null)
            : fail(400, 'defaultWorkspaceId must be a string or null'))
        if (body.onboardingDismissed !== undefined && typeof body.onboardingDismissed !== 'boolean') {
          fail(400, 'onboardingDismissed must be a boolean')
        }
        return {
          schemaVersion: SCHEMA_VERSION,
          defaultWorkspaceId,
          onboardingDismissed: body.onboardingDismissed === true,
        }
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
            await atomicWriteStateBytes(baseDir, [spec.file], Buffer.from(JSON.stringify(next, null, 2) + '\n', 'utf8'))
          })
          return send(res, 200, next)
        }
        fail(405, 'method not allowed', { allow: 'GET, PUT' })
      }

      if (tail === WORKBENCH_STATE_RESOURCES.workspaceDirectory) {
        if (req.method === 'GET') {
          return send(res, 200, {
            schemaVersion: SCHEMA_VERSION,
            defaultParentDir: defaultWorkspaceParentDir,
            defaultName: DEFAULT_WORKSPACE_NAME,
            suggestedPath: join(defaultWorkspaceParentDir, DEFAULT_WORKSPACE_NAME),
            separator: sep,
          })
        }
        if (req.method === 'POST') {
          const body = await readJsonBody(req, MAX_JSON_BODY)
          const targetDir = resolveWorkspaceTargetDir(body, defaultWorkspaceParentDir, homePath)
          const result = await withLock(`ws-dir:${targetDir}`, () => ensureLocalWorkspaceDirectory(targetDir))
          return send(res, result.existed ? 200 : 201, { schemaVersion: SCHEMA_VERSION, ...result })
        }
        fail(405, 'method not allowed', { allow: 'GET, POST' })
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
            await atomicWriteStateBytes(baseDir, ['staging-materials', fileName], bytes)
            if (previous && typeof previous.file === 'string' && previous.file !== fileName
              && SAFE_BASENAME_RE.test(previous.file) && !previous.file.includes('..')) {
              const oldTarget = await resolveStateFilePath(baseDir, ['staging-materials', previous.file])
              await unlink(oldTarget).catch(error => {
                if (error?.code !== 'ENOENT') throw error
              })
            }
            const filtered = existingItems.filter(entry => entry && entry.id !== id)
            filtered.push(item)
            await atomicWriteStateBytes(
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
            const filePath = await resolveStateFilePath(baseDir, ['staging-materials', item.file])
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
              const target = await resolveStateFilePath(baseDir, ['staging-materials', item.file])
              await unlink(target).catch(error => {
                if (error?.code !== 'ENOENT') throw error
              })
            }
            const nextItems = items.filter(entry => entry?.id !== id)
            await atomicWriteStateBytes(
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
  const bindHost = typeof webServer.host === 'string' && webServer.host.trim()
    ? (webServer.host.includes(':') && !webServer.host.startsWith('[') ? `[${webServer.host.trim()}]` : webServer.host.trim())
    : null
  const mergedConfig = bindHost
    ? { ...config, trustedHosts: [...(Array.isArray(config.trustedHosts) ? config.trustedHosts : []), bindHost] }
    : config
  const prefix = workbenchStateBasePath(mergedConfig.mountPrefix)
  const handler = createWorkbenchStateHandler(mergedConfig)
  if (typeof ctx?.effect === 'function') {
    return ctx.effect(() => webServer.register({ kind: 'prefix', path: prefix, handler }), 'workbench state persistence')
  }
  return webServer.register({ kind: 'prefix', path: prefix, handler })
}
