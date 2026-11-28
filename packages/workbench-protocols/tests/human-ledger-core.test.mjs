import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import {
  LedgerFailure,
  canonical,
  createHumanDecisionsLedgerHandler,
  createHumanRecordsLedgerHandler,
  digest,
  exactKeys,
  failLedger,
  isIsoTimestamp,
  isPathFreeText,
  isSafeText,
  isUuid,
  isValidId,
  openAppendOnlyLedgerDb,
  packageTextSafe,
} from '../src/human-ledger-core.mjs'

const postReq = (url, body) => new Request(url, {
  method: 'POST',
  body: typeof body === 'string' ? body : JSON.stringify(body),
})

test('shared ledger primitives validate ids, uuids, timestamps, and path-free text', () => {
  assert.equal(canonical({ b: 1, a: { d: 2, c: 3 } }), '{"a":{"c":3,"d":2},"b":1}')
  assert.equal(digest({ a: 1 }).length, 64)
  assert.throws(() => failLedger(409, 'HEAD_CONFLICT'), err => err instanceof LedgerFailure && err.status === 409 && err.code === 'HEAD_CONFLICT')

  assert.equal(isValidId('req-1_a.b'), true)
  assert.equal(isValidId('bad id'), false)
  assert.equal(isUuid('6be2f769-309b-45be-85f3-dd62c0dcecae'), true)
  assert.equal(isUuid('not-a-uuid'), false)
  assert.equal(isIsoTimestamp('2026-11-28T12:00:00.000Z'), true)
  assert.equal(isIsoTimestamp('2026-11-28T12:00:00Z'), false)

  assert.equal(isSafeText('hello world'), true)
  assert.equal(isSafeText('bad\u0007bell'), false)
  assert.equal(isPathFreeText('plain label'), true)
  assert.equal(isPathFreeText('/tmp/secret.txt'), false)
  assert.equal(isPathFreeText('https://example.test/a'), false)
  assert.equal(exactKeys({ a: 1, b: 2 }, ['a', 'b']), true)
  assert.equal(exactKeys({ a: 1 }, ['a', 'b']), false)

  assert.equal(packageTextSafe({ method: 'targeted LC-MS/MS', nested: ['ok', 42, null] }), true)
  assert.equal(packageTextSafe({ method: '/tmp/private.csv' }), false)
  assert.equal(packageTextSafe({ method: 'see notes/secret.txt' }), false)
})

test('openAppendOnlyLedgerDb does not create on readOnly and enforces user_version and applicationId', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ledger-db-'))
  try {
    const missing = join(dir, 'missing.sqlite3')
    assert.equal(openAppendOnlyLedgerDb(missing, false, { tableSql: 'CREATE TABLE events (id INTEGER PRIMARY KEY)' }), null)
    assert.equal(existsSync(missing), false)

    const dbPath = join(dir, 'store.sqlite3')
    const created = openAppendOnlyLedgerDb(dbPath, true, {
      tableSql: 'CREATE TABLE events (sequence INTEGER PRIMARY KEY)',
      applicationId: 123456,
    })
    assert.equal(created.prepare('PRAGMA user_version').get().user_version, 1)
    assert.equal(created.prepare('PRAGMA application_id').get().application_id, 123456)
    created.close()

    assert.throws(
      () => openAppendOnlyLedgerDb(dbPath, false, { tableSql: '', applicationId: 999999 }),
      err => err instanceof LedgerFailure && err.status === 500 && err.code === 'UNSUPPORTED_STORE',
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('createHumanRecordsLedgerHandler supports pluggable recordTypes, transitions, references, replay, and tamper checks', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'records-core-'))
  try {
    const dbPath = join(dir, 'records.sqlite3')
    let sourceOnline = true
    const artifactId = '6be2f769-309b-45be-85f3-dd62c0dcecae'
    const bundleId = '6be2f769-309b-45be-85f3-dd62c0dcecaf'

    const handler = createHumanRecordsLedgerHandler({
      db: dbPath,
      now: () => '2026-11-28T10:00:00.000Z',
      recordTypes: {
        artifact: {
          normalizePayload(payload, _input, helpers) {
            if (!helpers.exactKeys(payload, ['entity_id', 'label']) || !helpers.isPathFreeText(payload.entity_id) || !helpers.isPathFreeText(payload.label)) {
              helpers.fail(400, 'INVALID_REQUEST')
            }
            return { entity_id: payload.entity_id.trim(), label: payload.label.trim() }
          },
          async verifySource(req) {
            if (!sourceOnline) failLedger(503, 'SOURCE_UNAVAILABLE')
            const entityId = req.payload?.entity_id
            if (entityId === 'unknown') failLedger(409, 'BINDING_UNVERIFIED')
          },
        },
        bundle: {
          normalizePayload(payload, _input, helpers) {
            if (!helpers.exactKeys(payload, ['entity_id', 'stage', 'artifact_ref'])
              || !helpers.isPathFreeText(payload.entity_id)
              || !['draft', 'approved'].includes(payload.stage)
              || (payload.artifact_ref !== null && (!helpers.exactKeys(payload.artifact_ref, ['object_id', 'event_id', 'receipt'])
                || !helpers.isUuid(payload.artifact_ref.object_id) || !helpers.isUuid(payload.artifact_ref.event_id)))) {
              helpers.fail(400, 'INVALID_REQUEST')
            }
            return {
              entity_id: payload.entity_id.trim(),
              stage: payload.stage,
              artifact_ref: payload.artifact_ref,
            }
          },
          validateTransition(prev, next) {
            if (!prev) return next.stage === 'draft'
            return !(prev.stage === 'approved' && next.stage === 'draft')
          },
          validateReferences(db, req, beforeSequence, helpers) {
            const ref = req.payload?.artifact_ref
            if (!ref) return
            const history = helpers.readStream(db, { type: 'artifact', dataset_version: req.dataset_version, object_id: ref.object_id }).events
            const eligible = beforeSequence === null ? history : history.filter(e => e.sequence < beforeSequence)
            const target = eligible.at(-1)
            if (!target || target.event_id !== ref.event_id || target.receipt !== ref.receipt || target.request.action === 'withdraw') {
              helpers.fail(beforeSequence === null ? 409 : 500, beforeSequence === null ? 'REFERENCE_CONFLICT' : 'INTEGRITY_FAILURE')
            }
          },
        },
        note: {
          allowEntityFilter: false,
          normalizePayload(payload, _input, helpers) {
            if (!helpers.exactKeys(payload, ['text']) || !helpers.isPathFreeText(payload.text)) helpers.fail(400, 'INVALID_REQUEST')
            return { text: payload.text.trim() }
          },
        },
      },
    })

    // Disallowed method & oversized body & invalid JSON
    assert.equal((await handler(new Request('http://localhost/api/human-records', { method: 'DELETE' }))).status, 405)
    assert.equal((await handler(postReq('http://localhost/api/human-records', '{bad'))).status, 400)
    assert.equal((await handler(postReq('http://localhost/api/human-records', 'x'.repeat(33000)))).status, 413)

    // Disallowed entity_id filter when allowEntityFilter is false
    assert.equal((await handler(new Request('http://localhost/api/human-records?type=note&dataset_version=ds1&entity_id=E1'))).status, 400)

    // Record artifact
    const artReq = {
      request_id: 'req-art-1',
      type: 'artifact',
      object_id: artifactId,
      dataset_version: 'ds1',
      expected_head: null,
      action: 'record',
      operator: 'Alice',
      reason: 'initial upload',
      payload: { entity_id: 'E1', label: 'raw trace' },
    }
    const artRes = await handler(postReq('http://localhost/api/human-records', artReq))
    assert.equal(artRes.status, 201)
    const artBody = await artRes.json()
    assert.equal(artBody.event.attribution.verified, false)
    assert.equal(artBody.receipt, artBody.event.receipt)

    // Idempotent replay works even offline; mismatched replay returns 409 REQUEST_CONFLICT
    sourceOnline = false
    const replay = await handler(postReq('http://localhost/api/human-records', artReq))
    assert.equal(replay.status, 200)
    assert.deepEqual(await replay.json(), artBody)
    assert.equal((await handler(postReq('http://localhost/api/human-records', { ...artReq, reason: 'changed' }))).status, 409)
    sourceOnline = true

    // Record bundle referencing artifact, transition draft -> approved, reject approved -> draft
    const ref = { object_id: artifactId, event_id: artBody.event.event_id, receipt: artBody.receipt }
    const bundleReq = {
      request_id: 'req-b-1',
      type: 'bundle',
      object_id: bundleId,
      dataset_version: 'ds1',
      expected_head: null,
      action: 'record',
      operator: 'Alice',
      reason: 'create bundle',
      payload: { entity_id: 'E1', stage: 'draft', artifact_ref: ref },
    }
    const b1 = await (await handler(postReq('http://localhost/api/human-records', bundleReq))).json()
    const b2Res = await handler(postReq('http://localhost/api/human-records', {
      ...bundleReq,
      request_id: 'req-b-2',
      action: 'correct',
      expected_head: b1.event.event_id,
      payload: { entity_id: 'E1', stage: 'approved', artifact_ref: ref },
    }))
    assert.equal(b2Res.status, 201)
    const b2 = await b2Res.json()

    // Illegal transition -> 409 LIFECYCLE_CONFLICT
    const badTransition = await handler(postReq('http://localhost/api/human-records', {
      ...bundleReq,
      request_id: 'req-b-3',
      action: 'correct',
      expected_head: b2.event.event_id,
      payload: { entity_id: 'E1', stage: 'draft', artifact_ref: ref },
    }))
    assert.equal(badTransition.status, 409)
    assert.equal((await badTransition.json()).error, 'LIFECYCLE_CONFLICT')

    // List by entity_id and read single object
    const list = await (await handler(new Request('http://localhost/api/human-records?type=bundle&dataset_version=ds1&entity_id=E1'))).json()
    assert.equal(list.items.length, 1)
    assert.equal(list.items[0].head, b2.event.event_id)

    // Withdraw artifact: bundle history remains readable because artifact was valid before bundle sequence
    const artWithdraw = await handler(postReq('http://localhost/api/human-records', {
      ...artReq,
      request_id: 'req-art-w',
      action: 'withdraw',
      expected_head: artBody.event.event_id,
      payload: null,
    }))
    assert.equal(artWithdraw.status, 201)
    const bundleRead = await handler(new Request(`http://localhost/api/human-records?type=bundle&dataset_version=ds1&object_id=${bundleId}`))
    assert.equal(bundleRead.status, 200)

    // New bundle referencing withdrawn artifact -> 409 REFERENCE_CONFLICT
    const staleRefRes = await handler(postReq('http://localhost/api/human-records', {
      ...bundleReq,
      request_id: 'req-b-stale',
      object_id: '6be2f769-309b-45be-85f3-dd62c0dceca0',
      payload: { entity_id: 'E1', stage: 'draft', artifact_ref: ref },
    }))
    assert.equal(staleRefRes.status, 409)
    assert.equal((await staleRefRes.json()).error, 'REFERENCE_CONFLICT')

    // Tampered SQLite row -> 500 INTEGRITY_FAILURE
    const rawDb = new DatabaseSync(dbPath)
    rawDb.exec("UPDATE events SET receipt = '0000' WHERE request_id = 'req-b-1'")
    rawDb.close()
    const tampered = await handler(new Request(`http://localhost/api/human-records?type=bundle&dataset_version=ds1&object_id=${bundleId}`))
    assert.equal(tampered.status, 500)
    assert.equal((await tampered.json()).error, 'INTEGRITY_FAILURE')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('createHumanDecisionsLedgerHandler enforces source verification, vanished override, corrections, withdrawals, and integrity', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'decisions-core-'))
  try {
    const dbPath = join(dir, 'decisions.sqlite3')

    // Default fail-closed when verifySource omitted
    const strictHandler = createHumanDecisionsLedgerHandler({ db: dbPath })
    const baseReq = {
      request_id: 'dec-1',
      hypothesis_id: 'H1',
      revision: 1,
      dataset_version: 'ds1',
      expected_head: null,
      decision: 'selected',
      reason: 'strong replication',
      operator: 'Ada',
      budget: 2,
      override_reason: null,
    }
    const noSourceRes = await strictHandler(postReq('http://localhost/api/human-decisions', baseReq))
    assert.equal(noSourceRes.status, 503)
    assert.equal((await noSourceRes.json()).error, 'SOURCE_UNAVAILABLE')

    // Pluggable verifySource returning vanished: true requires override_reason for selected
    let vanishedFlag = true
    const handler = createHumanDecisionsLedgerHandler({
      db: dbPath,
      now: () => '2026-11-28T11:00:00.000Z',
      verifySource: async () => vanishedFlag,
    })
    const needOverride = await handler(postReq('http://localhost/api/human-decisions', baseReq))
    assert.equal(needOverride.status, 400)
    assert.equal((await needOverride.json()).error, 'OVERRIDE_REQUIRED')

    const createdRes = await handler(postReq('http://localhost/api/human-decisions', {
      ...baseReq,
      override_reason: 'manual follow-up justified',
    }))
    assert.equal(createdRes.status, 201)
    const created = await createdRes.json()
    assert.equal(created.event.vanished, true)

    // Idempotent replay works even if source throws later
    const prevVerify = vanishedFlag
    const offlineHandler = createHumanDecisionsLedgerHandler({
      db: dbPath,
      verifySource: async () => { throw new LedgerFailure(503, 'SOURCE_UNAVAILABLE') },
    })
    const replay = await offlineHandler(postReq('http://localhost/api/human-decisions', {
      ...baseReq,
      override_reason: 'manual follow-up justified',
    }))
    assert.equal(replay.status, 200)
    assert.deepEqual(await replay.json(), created)
    vanishedFlag = prevVerify

    // Correction and withdrawal
    vanishedFlag = false
    const corrRes = await handler(postReq('http://localhost/api/human-decisions', {
      ...baseReq,
      request_id: 'dec-2',
      expected_head: created.event.event_id,
      kind: 'correction',
      change_reason: 'updated assessment',
      decision: 'deferred',
    }))
    assert.equal(corrRes.status, 201)
    const corr = await corrRes.json()

    const withdrawRes = await handler(postReq('http://localhost/api/human-decisions', {
      request_id: 'dec-3',
      hypothesis_id: 'H1',
      revision: 1,
      dataset_version: 'ds1',
      expected_head: corr.event.event_id,
      kind: 'withdrawal',
      change_reason: 'withdrawn',
      operator: 'Ada',
    }))
    assert.equal(withdrawRes.status, 201)

    const read = await (await handler(new Request('http://localhost/api/human-decisions?hypothesis_id=H1&revision=1&dataset_version=ds1'))).json()
    assert.equal(read.events.length, 3)
    assert.equal(read.current, null)

    // Rehash tampering detected as 500 INTEGRITY_FAILURE
    const rawDb = new DatabaseSync(dbPath)
    const row = rawDb.prepare('SELECT event_json FROM events WHERE request_id = ?').get('dec-1')
    const parsed = JSON.parse(row.event_json)
    parsed.kind = 'tampered'
    const body = canonical(parsed)
    rawDb.prepare('UPDATE events SET event_json = ?, receipt = ? WHERE request_id = ?').run(
      body,
      createHash('sha256').update(body).digest('hex'),
      'dec-1',
    )
    rawDb.close()
    const badRead = await handler(new Request('http://localhost/api/human-decisions?hypothesis_id=H1&revision=1&dataset_version=ds1'))
    assert.equal(badRead.status, 500)
    assert.equal((await badRead.json()).error, 'INTEGRITY_FAILURE')

    // Standalone mode with requireSourceVerification: false
    const standaloneDb = join(dir, 'standalone.sqlite3')
    const standalone = createHumanDecisionsLedgerHandler({ db: standaloneDb, requireSourceVerification: false })
    const standaloneRes = await standalone(postReq('http://localhost/api/human-decisions', { ...baseReq, request_id: 's-1' }))
    assert.equal(standaloneRes.status, 201)
    assert.equal((await standaloneRes.json()).event.vanished, null)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
