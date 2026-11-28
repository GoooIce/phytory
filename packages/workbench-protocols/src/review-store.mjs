/**
 * Fixed review store: one directory per snapshot, written once, with the hash
 * outside the body and the access ledger separate from both.
 *
 * No request may choose a path. Ids are host-generated ULIDs; every read
 * re-hashes the exact stored bytes and fails closed on mismatch.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { chmod, lstat, mkdir, readFile, readdir, realpath, rename, rm, rmdir, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'

import { SnapshotError, bodyHash, buildManifest, verifyBody } from './review-snapshot.mjs'

export const DEFAULT_STORE_ROOT = process.env.PHYTORY_REVIEWS_ROOT || join(process.cwd(), 'processed', 'reviews')
const LEDGER_SCHEMAS = new Set(['phytory.canvas-review-ledger/1', 'genieyumi.canvas-review-ledger/1'])
const ID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/

function storeError(code, message, issues = [], status = 400) {
  const error = new SnapshotError(code, message, issues)
  error.status = status
  return error
}

export function isSnapshotId(value) {
  return typeof value === 'string' && ID_RE.test(value)
}

/** Time-ordered ULID (26 Crockford base32 chars). */
export function ulid(now = Date.now(), random = randomBytes) {
  let time = Math.max(0, Math.floor(now))
  let timeText = ''
  for (let index = 0; index < 10; index += 1) {
    timeText = CROCKFORD[time % 32] + timeText
    time = Math.floor(time / 32)
  }
  const bytes = random(10)
  let bits = ''
  for (const byte of bytes) bits += byte.toString(2).padStart(8, '0')
  let entropy = ''
  for (let index = 0; index < 80; index += 5) {
    entropy += CROCKFORD[parseInt(bits.slice(index, index + 5), 2)]
  }
  return timeText + entropy
}

export function tokenHash(token) {
  return createHash('sha256').update(token, 'utf8').digest('hex')
}

function hashBuffer(hex) {
  return Buffer.from(hex, 'hex')
}

function safeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false
  return timingSafeEqual(hashBuffer(a), hashBuffer(b))
}

function emptyLedger(id) {
  return { schema: 'phytory.canvas-review-ledger/1', id, tokens: [], submission: null, revocation: null }
}

function accessState(ledger) {
  return {
    activeLinkCount: ledger.tokens.filter(token => token.revokedAt == null).length,
    accessRevision: createHash('sha256').update(JSON.stringify(ledger)).digest('hex'),
  }
}

function checkConfirmation(ledger, input) {
  const { expectedActiveCount: count, expectedAccessRevision: revision } = input
  if ((count !== undefined && (!Number.isSafeInteger(count) || count < 0))
    || (revision !== undefined && (typeof revision !== 'string' || !/^[a-f0-9]{64}$/.test(revision)))) {
    throw storeError('SHARE_CONFIRMATION_INVALID', 'share confirmation is invalid')
  }
  const current = accessState(ledger)
  if ((count !== undefined && count !== current.activeLinkCount)
    || (revision !== undefined && revision !== current.accessRevision)) {
    throw storeError('SHARE_STATE_CHANGED', 'active links changed; refresh and confirm again', [], 409)
  }
}

export function createReviewStore(options = {}) {
  const root = resolve(options.root ?? DEFAULT_STORE_ROOT)
  const now = options.now ?? (() => new Date().toISOString())
  const random = options.random ?? randomBytes
  const tokenRandom = options.tokenRandom ?? randomBytes

  async function ensureRoot() {
    await mkdir(root, { recursive: true, mode: 0o700 })
    await chmod(root, 0o700).catch(() => {})
    // The root itself is host-configured, not request-controlled. macOS may
    // resolve /var -> /private/var; canonicalize for the traversal check below.
    return realpath(root)
  }

  function snapshotDir(id) {
    if (!isSnapshotId(id)) throw storeError('INVALID_SNAPSHOT', 'snapshot id must be a 26-char ULID')
    return join(root, id)
  }

  async function assertRealDir(id) {
    const directory = snapshotDir(id)
    let info
    try {
      info = await lstat(directory)
    } catch {
      throw storeError('SNAPSHOT_NOT_FOUND', 'snapshot not found', [], 404)
    }
    if (info.isSymbolicLink()) throw storeError('PATH_ESCAPE', 'symlinked snapshot directories are rejected', [], 500)
    if (!info.isDirectory()) throw storeError('SNAPSHOT_NOT_FOUND', 'snapshot not found', [], 404)
    return directory
  }

  async function writeSnapshot(serialized, manifest) {
    await ensureRoot()
    const id = manifest?.id
    if (!isSnapshotId(id)) throw storeError('INVALID_SNAPSHOT', 'snapshot id must be a 26-char ULID')
    const finalDir = snapshotDir(id)
    try {
      await lstat(finalDir)
      throw storeError('SNAPSHOT_EXISTS', 'snapshot already exists; a new freeze must use a new id', [], 409)
    } catch (error) {
      if (error instanceof SnapshotError) throw error
      // ENOENT is expected: the id is new.
    }
    const staging = join(root, `.staging-${id}-${random(4).toString('hex')}`)
    await mkdir(staging, { recursive: true, mode: 0o700 })
    try {
      await writeFile(join(staging, 'body.json'), serialized, { mode: 0o600, flag: 'wx' })
      await writeFile(join(staging, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600, flag: 'wx' })
      await writeFile(join(staging, 'ledger.json'), `${JSON.stringify(emptyLedger(id), null, 2)}\n`, { mode: 0o600, flag: 'wx' })
      const realRoot = await realpath(root)
      const realParent = await realpath(dirname(staging))
      if (realParent !== realRoot) throw storeError('PATH_ESCAPE', 'staging escaped the review store', [], 500)
      await rename(staging, finalDir)
    } catch (error) {
      await rm(staging, { recursive: true, force: true }).catch(() => {})
      if (error instanceof SnapshotError) throw error
      throw storeError('STORE_UNAVAILABLE', `could not write snapshot: ${error.message}`, [], 500)
    }
    return { id, directory: finalDir }
  }

  async function readSnapshot(id) {
    await ensureRoot()
    const directory = await assertRealDir(id)
    let serialized
    let manifest
    try {
      serialized = await readFile(join(directory, 'body.json'))
      manifest = JSON.parse(await readFile(join(directory, 'manifest.json'), 'utf8'))
    } catch {
      throw storeError('STORE_UNAVAILABLE', 'snapshot files are unreadable', [], 500)
    }
    const verification = verifyBody(serialized, manifest)
    if (!verification.ok) {
      throw storeError('SNAPSHOT_HASH_MISMATCH', 'snapshot body hash does not match its manifest', [], 500)
    }
    let body
    try {
      body = JSON.parse(serialized.toString('utf8'))
    } catch {
      throw storeError('SNAPSHOT_HASH_MISMATCH', 'snapshot body is not valid JSON', [], 500)
    }
    // Access summaries are projected from the atomic ledger, so a separate
    // manifest write cannot make a completed share/revoke appear to have failed.
    const ledger = await readLedger(id)
    return { id, body, manifest: { ...manifest, submission: ledger.submission, revocation: ledger.revocation }, serialized }
  }

  async function readLedger(id) {
    const directory = await assertRealDir(id)
    try {
      const ledger = JSON.parse(await readFile(join(directory, 'ledger.json'), 'utf8'))
      if (!LEDGER_SCHEMAS.has(ledger.schema) || ledger.id !== id || !Array.isArray(ledger.tokens)
        || ledger.tokens.some(token => !token || typeof token.tokenHash !== 'string' || !/^[a-f0-9]{64}$/.test(token.tokenHash)
          || typeof token.createdAt !== 'string' || (token.revokedAt != null && typeof token.revokedAt !== 'string'))
        || !Object.hasOwn(ledger, 'submission') || !Object.hasOwn(ledger, 'revocation')) throw new Error('invalid ledger')
      return ledger
    } catch {
      throw storeError('REVIEW_LEDGER_INVALID', 'snapshot access ledger is unreadable', [], 500)
    }
  }

  async function mutateAccess(id, mutate) {
    const directory = await assertRealDir(id)
    const lock = join(directory, '.access.lock')
    const deadline = Date.now() + 1500
    while (true) {
      try { await mkdir(lock, { mode: 0o700 }); break } catch (error) {
        if (error.code !== 'EEXIST') throw error
        if (Date.now() >= deadline) throw storeError('REVIEW_BUSY', 'another access change is in progress; retry after reading', [], 503)
        await new Promise(resolve => setTimeout(resolve, 20))
      }
    }
    try { return await mutate(await readLedger(id)) } finally { await rmdir(lock) }
  }

  async function updateManifest(id, patch) {
    const directory = await assertRealDir(id)
    const target = join(directory, 'manifest.json')
    let current
    try {
      current = JSON.parse(await readFile(target, 'utf8'))
    } catch {
      throw storeError('STORE_UNAVAILABLE', 'snapshot manifest is unreadable', [], 500)
    }
    const next = { ...current, ...patch }
    const temporary = join(directory, `.manifest-${random(4).toString('hex')}.tmp`)
    await writeFile(temporary, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600, flag: 'wx' })
    await rename(temporary, target)
    return next
  }

  async function writeLedger(id, ledger) {
    const directory = await assertRealDir(id)
    const target = join(directory, 'ledger.json')
    const temporary = join(directory, `.ledger-${random(4).toString('hex')}.tmp`)
    await writeFile(temporary, `${JSON.stringify(ledger, null, 2)}\n`, { mode: 0o600, flag: 'wx' })
    await rename(temporary, target)
    return ledger
  }

  function newToken() {
    return tokenRandom(32).toString('base64url')
  }

  async function share(id, submission = {}) {
    const mode = submission.mode === undefined ? 'rotate' : submission.mode
    if (!['append', 'rotate'].includes(mode)) throw storeError('SHARE_MODE_INVALID', 'share mode must be append or rotate')
    return mutateAccess(id, async ledger => {
      checkConfirmation(ledger, submission)
      const at = now()
      if (mode === 'rotate') {
        for (const token of ledger.tokens) {
          if (token.revokedAt === null || token.revokedAt === undefined) token.revokedAt = at
        }
      }
      const token = newToken()
      if (!TOKEN_RE.test(token)) throw storeError('TOKEN_INVALID', 'generated token is malformed', [], 500)
      ledger.tokens.push({
        tokenHash: tokenHash(token),
        createdAt: at,
        revokedAt: null,
        actor: submission.actor ?? null,
        role: submission.role ?? null,
        note: submission.note ?? null,
        method: submission.method ?? 'manual',
      })
      ledger.submission = {
        actor: submission.actor ?? null,
        role: submission.role ?? null,
        note: submission.note ?? null,
        submittedAt: at,
        method: submission.method ?? 'manual',
      }
      ledger.revocation = null
      await writeLedger(id, ledger)
      return { token, ledger }
    })
  }

  async function revoke(id, confirmation = {}) {
    return mutateAccess(id, async ledger => {
      checkConfirmation(ledger, confirmation)
      const at = now()
      for (const token of ledger.tokens) {
        if (token.revokedAt === null || token.revokedAt === undefined) token.revokedAt = at
      }
      ledger.revocation = { revokedAt: at }
      await writeLedger(id, ledger)
      return ledger
    })
  }

  async function verifyToken(id, token) {
    if (typeof token !== 'string' || !TOKEN_RE.test(token)) return null
    const ledger = await readLedger(id)
    const expected = tokenHash(token)
    for (const entry of ledger.tokens) {
      if (entry.revokedAt !== null && entry.revokedAt !== undefined) continue
      if (safeEqualHex(entry.tokenHash, expected)) return ledger
    }
    return null
  }

  async function listSnapshots(projectId) {
    await ensureRoot()
    const entries = await readdir(root, { withFileTypes: true })
    const items = []
    for (const entry of entries) {
      if (!entry.isDirectory() || !isSnapshotId(entry.name)) continue
      try {
        const manifest = JSON.parse(await readFile(join(root, entry.name, 'manifest.json'), 'utf8'))
        if (projectId && manifest.project?.id !== projectId) continue
        const ledger = await readLedger(entry.name)
        const active = ledger.tokens.some((token) => token.revokedAt === null || token.revokedAt === undefined)
        items.push({
          id: entry.name,
          createdAt: manifest.createdAt,
          actor: manifest.actor,
          dataset: manifest.dataset,
          hash: manifest.hash,
          hashAlgorithm: manifest.hashAlgorithm,
          scope: manifest.scope,
          project: manifest.project,
          frozen: true,
          shared: active && ledger.revocation === null,
          ...accessState(ledger),
          revoked: ledger.revocation !== null,
          submission: ledger.submission,
        })
      } catch (error) {
        // A broken access ledger must not look like an empty active-link set.
        if (error.code === 'REVIEW_LEDGER_INVALID') throw error
        // Other corrupt snapshot files still fail closed when read directly.
      }
    }
    return items.sort((left, right) => (left.createdAt < right.createdAt ? 1 : -1))
  }

  return {
    root,
    ensureRoot,
    writeSnapshot,
    readSnapshot,
    updateManifest,
    readLedger,
    writeLedger,
    share,
    revoke,
    verifyToken,
    listSnapshots,
    now,
  }
}

export { buildManifest, bodyHash }
