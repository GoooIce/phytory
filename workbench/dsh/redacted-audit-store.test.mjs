import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, stat, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import {
  appendBoundedRedactedJsonAuditEntry,
  assertNoSymlinkAuditPath,
  atomicWriteAudit0600,
  atomicWriteJson0600,
  createRedactedJsonLedgerStore,
  createRedactedJsonlAuditStore,
  resolveDefaultAuditFilePath,
} from './redacted-audit-store.mjs'
import { withTempWorkspace } from './test-host.mjs'

const makeTempDir = (t) => withTempWorkspace(t, { prefix: 'redacted-audit-store-' })

test('atomicWriteAudit0600 enforces 0o600 permissions even under permissive umask (0o000)', async (t) => {
  if (process.platform === 'win32') return
  const dir = await makeTempDir(t)
  const target = join(dir, 'nested', 'audit.json')
  const prevUmask = process.umask(0o000)
  try {
    await atomicWriteJson0600(target, { schemaVersion: 1, entries: [{ ok: true }] })
    const st = await stat(target)
    assert.equal(st.mode & 0o777, 0o600, 'explicit handle.chmod(0o600) must override permissive umask')
    assert.deepEqual(JSON.parse(await readFile(target, 'utf8')), { schemaVersion: 1, entries: [{ ok: true }] })
  } finally {
    process.umask(prevUmask)
  }
})

test('atomicWriteAudit0600 rejects symlink target, symlink parent dir, AND pre-rename TOCTOU symlink swap while cleaning up temp files', async (t) => {
  const dir = await makeTempDir(t)
  const victim = join(dir, 'victim.txt')
  await writeFile(victim, 'ORIGINAL_UNTOUCHED', 'utf8')

  // 1. Pre-existing symlink target rejected before mkdir/open
  const symlinkTarget = join(dir, 'existing-link.json')
  await symlink(victim, symlinkTarget)
  await assert.rejects(
    () => atomicWriteJson0600(symlinkTarget, { shouldFail: true }),
    /unsafe audit file/i,
  )
  assert.equal(await readFile(victim, 'utf8'), 'ORIGINAL_UNTOUCHED')

  // 2. Pre-existing symlink parent dir rejected
  const outsideDir = join(dir, 'outside')
  await mkdir(outsideDir, { recursive: true })
  const symlinkParent = join(dir, 'link-dir')
  await symlink(outsideDir, symlinkParent)
  await assert.rejects(
    () => atomicWriteJson0600(join(symlinkParent, 'audit.json'), { shouldFail: true }),
    /unsafe audit directory/i,
  )
  assert.equal(existsSync(join(outsideDir, 'audit.json')), false)

  // 3. Pre-rename TOCTOU symlink swap: target becomes a symlink AFTER temp open/write/close,
  //    right before rename() -> pre-rename assertNoSymlinkAuditPath must reject and unlink temp.
  const toctouDir = join(dir, 'toctou')
  const toctouTarget = join(toctouDir, 'audit.json')
  let capturedTempPath = null
  await assert.rejects(
    () => atomicWriteAudit0600(toctouTarget, '{"race":true}\n', {
      async beforeRename({ target, temporary }) {
        capturedTempPath = temporary
        assert.equal(existsSync(temporary), true, 'temp file must exist before rename')
        await symlink(victim, target)
      },
    }),
    /unsafe audit file/i,
  )
  assert.ok(capturedTempPath)
  assert.equal(existsSync(capturedTempPath), false, 'temporary file must be cleaned up in finally')
  assert.equal(await readFile(victim, 'utf8'), 'ORIGINAL_UNTOUCHED', 'symlink victim must never be overwritten')
  const leftovers = (await readdir(toctouDir)).filter((name) => name.endsWith('.tmp'))
  assert.deepEqual(leftovers, [])
})

test('createRedactedJsonLedgerStore, createRedactedJsonlAuditStore, and appendBoundedRedactedJsonAuditEntry serialize concurrent writes and enforce 0o600 + bounds', async (t) => {
  const dir = await makeTempDir(t)
  const prevUmask = process.platform === 'win32' ? null : process.umask(0o000)

  try {
    // 1. JSON summary ledger store
    const ledgerPath = resolveDefaultAuditFilePath({ stateDir: dir }, 'sample-ledger', 'audit.json')
    const ledger = createRedactedJsonLedgerStore({
      filePath: ledgerPath,
      maxEvents: 5,
      createEmpty: () => ({ schemaVersion: 1, total: 0, recentEvents: [] }),
      normalize: (raw, maxEvents) => ({
        schemaVersion: 1,
        total: Number(raw?.total) || 0,
        recentEvents: Array.isArray(raw?.recentEvents) ? raw.recentEvents.slice(-maxEvents) : [],
      }),
      sanitizeEvent: (ev) => ({ id: String(ev.id) }),
      applyEvent: (state, ev) => {
        state.total += 1
        state.recentEvents.push(ev)
      },
      buildSummary: (state, limit) => ({
        total: state.total,
        recentEvents: state.recentEvents.slice(-limit),
      }),
    })
    await Promise.all(Array.from({ length: 12 }, (_, i) => ledger.record({ id: `ev-${i}` })))
    const summary = await ledger.summary(10)
    assert.equal(summary.total, 12)
    assert.equal(summary.recentEvents.length, 5)
    assert.deepEqual(summary.recentEvents.map((e) => e.id), ['ev-7', 'ev-8', 'ev-9', 'ev-10', 'ev-11'])
    if (process.platform !== 'win32') {
      assert.equal((await stat(ledgerPath)).mode & 0o777, 0o600)
    }

    // 2. JSONL audit store
    const jsonlPath = resolveDefaultAuditFilePath({ stateDir: dir }, 'sample-jsonl', 'audit.jsonl')
    const jsonl = createRedactedJsonlAuditStore({
      filePath: jsonlPath,
      maxEvents: 4,
      sanitizeEntry: (raw) => ({ seq: Number(raw.seq) || 0 }),
    })
    await Promise.all(Array.from({ length: 10 }, (_, i) => jsonl.append({ seq: i + 1, secret: 'DROP_ME' })))
    const recent = await jsonl.readRecent(10)
    assert.equal(recent.length, 4)
    assert.equal((await readFile(jsonlPath, 'utf8')).includes('DROP_ME'), false)
    if (process.platform !== 'win32') {
      assert.equal((await stat(jsonlPath)).mode & 0o777, 0o600)
    }

    // 3. Bounded JSON record store (propagates symlink rejection)
    const boundedPath = join(dir, 'bounded', 'audit.json')
    await Promise.all(Array.from({ length: 8 }, (_, i) => appendBoundedRedactedJsonAuditEntry({
      filePath: boundedPath,
      maxEntries: 3,
      entry: { n: i, rawSecret: 'NEVER_PERSIST' },
      sanitizeEntry: (raw) => ({ n: raw.n }),
    })))
    const disk = JSON.parse(await readFile(boundedPath, 'utf8'))
    assert.equal(disk.schemaVersion, 1)
    assert.equal(disk.entries.length, 3)
    assert.equal(JSON.stringify(disk).includes('NEVER_PERSIST'), false)
    if (process.platform !== 'win32') {
      assert.equal((await stat(boundedPath)).mode & 0o777, 0o600)
    }

    // Direct helper check
    await assert.doesNotReject(() => assertNoSymlinkAuditPath(boundedPath))
  } finally {
    if (prevUmask !== null) process.umask(prevUmask)
  }
})
