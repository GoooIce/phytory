/**
 * Generic append-only SQLite ledger kernel for human records and human decisions.
 *
 * Domain-agnostic: carries zero domain record types, entity taxonomies, or
 * dataset API endpoints. Domain packs register record schemas and source
 * verifiers on top of these primitives and handler factories.
 */
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, openSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const MAX_RECORD_BODY_BYTES = 32768
const RECORDS_TABLE_SQL = 'CREATE TABLE events (sequence INTEGER PRIMARY KEY, request_id TEXT NOT NULL UNIQUE, request_hash TEXT NOT NULL, type TEXT NOT NULL, object_id TEXT NOT NULL, dataset_version TEXT NOT NULL, event_json TEXT NOT NULL, receipt TEXT NOT NULL)'
const DECISIONS_TABLE_SQL = 'CREATE TABLE IF NOT EXISTS events (sequence INTEGER PRIMARY KEY, request_id TEXT NOT NULL UNIQUE, request_hash TEXT NOT NULL, hypothesis_id TEXT NOT NULL, revision INTEGER NOT NULL, dataset_version TEXT NOT NULL, event_json TEXT NOT NULL, receipt TEXT NOT NULL)'

export const canonical = value => JSON.stringify(
  value,
  (_key, item) => (item && !Array.isArray(item) && typeof item === 'object'
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
    : item),
)

export const digest = value => createHash('sha256').update(canonical(value)).digest('hex')

export class LedgerFailure extends Error {
  constructor(status, code) {
    super(code)
    this.status = status
    this.code = code
  }
}

export const failLedger = (status, code) => {
  throw new LedgerFailure(status, code)
}

export const isValidId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value)

export const isUuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)

export const isSafeText = value => typeof value === 'string'
  && value.isWellFormed()
  && !/[\u0000-\u001f\u007f-\u009f\ufeff]/u.test(value)
  && value.length <= 4096

export const isPathFreeText = value => isSafeText(value)
  && value.trim().length > 0
  && !/(?:^|\s)(?:\/[^\s]+|~\/|\.\.?\/|[a-zA-Z]:[\\/]|\\\\)|[a-z]+:\/\/|[^\s/\\]+[/\\][^\s/\\]+/u.test(value)

export const exactKeys = (object, keys) => Boolean(
  object
  && typeof object === 'object'
  && !Array.isArray(object)
  && Object.keys(object).length === keys.length
  && keys.every(key => Object.hasOwn(object, key)),
)

export const isIsoTimestamp = value => typeof value === 'string'
  && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)
  && Number.isFinite(Date.parse(value))
  && new Date(value).toISOString() === value

export function packageTextSafe(value) {
  if (typeof value === 'string') {
    return value.isWellFormed()
      && value.length <= 4096
      && !/[\u0000-\u001f\u007f-\u009f\ufeff]/u.test(value)
      && !/(?:^|\s)(?:\/[^\s]+|~[\\/]|\.\.?[\\/]|[a-zA-Z]:[\\/]|\\\\)|[a-z]+:\/\/|(?:^|\s)[^\s/\\]+[\\/][^\s/\\]+\.[a-z0-9]{1,10}(?:\s|$)/iu.test(value)
  }
  if (Array.isArray(value)) return value.every(packageTextSafe)
  if (value && typeof value === 'object') return Object.values(value).every(packageTextSafe)
  return value === null || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))
}

export function openAppendOnlyLedgerDb(path, create, { tableSql, applicationId } = {}) {
  if (!create && !existsSync(path)) return null
  if (create) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    try {
      closeSync(openSync(path, 'wx', 0o600))
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
    }
  }
  const db = new DatabaseSync(path, { readOnly: !create })
  try {
    db.exec('PRAGMA busy_timeout=250')
    let version = db.prepare('PRAGMA user_version').get().user_version
    if (version === 0 && create) {
      db.exec('BEGIN IMMEDIATE')
      version = db.prepare('PRAGMA user_version').get().user_version
      if (version === 0) {
        const existingTables = db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'").get().n
        const currentAppId = db.prepare('PRAGMA application_id').get().application_id
        if (existingTables || (applicationId !== undefined && currentAppId !== 0)) {
          failLedger(500, 'UNSUPPORTED_STORE')
        }
        if (typeof tableSql !== 'string' || !tableSql.trim()) {
          failLedger(500, 'UNSUPPORTED_STORE')
        }
        db.exec(tableSql)
        if (applicationId !== undefined) {
          if (!Number.isSafeInteger(applicationId)) failLedger(500, 'UNSUPPORTED_STORE')
          db.exec(`PRAGMA application_id=${applicationId};`)
        }
        db.exec('PRAGMA user_version=1;')
      }
      db.exec('COMMIT')
      version = db.prepare('PRAGMA user_version').get().user_version
    }
    if (version !== 1) failLedger(500, 'UNSUPPORTED_STORE')
    if (applicationId !== undefined && db.prepare('PRAGMA application_id').get().application_id !== applicationId) {
      failLedger(500, 'UNSUPPORTED_STORE')
    }
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

function jsonResponse(value, status = 200) {
  return Response.json(value, { status, headers: { 'cache-control': 'no-store' } })
}

function resolveDbPath(options) {
  return options.db ?? (options.envDbKey ? process.env[options.envDbKey] : undefined) ?? options.defaultDbPath
}

function toRecordTypeMap(recordTypes) {
  if (recordTypes instanceof Map) return recordTypes
  if (recordTypes && typeof recordTypes === 'object') return new Map(Object.entries(recordTypes))
  return new Map()
}

function defaultExtractEntityId(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return undefined
  return payload.entity_id
}

export function createHumanRecordsLedgerHandler(options = {}) {
  const path = resolveDbPath(options)
  const recordTypes = toRecordTypeMap(options.recordTypes)
  const applicationId = options.applicationId ?? 1197036114
  const dbOpts = { tableSql: RECORDS_TABLE_SQL, applicationId }

  const getEntityId = (spec, payload) => (
    typeof spec?.extractEntityId === 'function' ? spec.extractEntityId(payload) : defaultExtractEntityId(payload)
  )

  const baseHelpers = {
    canonical,
    digest,
    LedgerFailure,
    fail: failLedger,
    failLedger,
    isValidId,
    isUuid,
    isPathFreeText,
    isSafeText,
    exactKeys,
    isIsoTimestamp,
    packageTextSafe,
    options,
  }

  function normalize(input) {
    const keys = ['request_id', 'type', 'object_id', 'dataset_version', 'expected_head', 'action', 'operator', 'reason', 'payload']
    if (
      !exactKeys(input, keys)
      || !isValidId(input.request_id)
      || !recordTypes.has(input.type)
      || !isUuid(input.object_id)
      || !isPathFreeText(input.dataset_version)
      || !(input.expected_head === null || isUuid(input.expected_head))
      || !['record', 'correct', 'withdraw'].includes(input.action)
      || !isPathFreeText(input.operator)
      || !isPathFreeText(input.reason)
    ) {
      failLedger(400, 'INVALID_REQUEST')
    }

    const spec = recordTypes.get(input.type)
    let normalizedPayload = null
    if (input.action === 'withdraw') {
      if (input.payload !== null) failLedger(400, 'INVALID_REQUEST')
    } else if (typeof spec?.normalizePayload === 'function') {
      try {
        normalizedPayload = spec.normalizePayload(input.payload, input, helpers)
      } catch (error) {
        if (error instanceof LedgerFailure) throw error
        failLedger(400, 'INVALID_REQUEST')
      }
      if (normalizedPayload === undefined) failLedger(400, 'INVALID_REQUEST')
    } else {
      if (!input.payload || typeof input.payload !== 'object' || Array.isArray(input.payload) || !packageTextSafe(input.payload)) {
        failLedger(400, 'INVALID_REQUEST')
      }
      normalizedPayload = input.payload
    }

    return {
      ...input,
      object_id: input.object_id.toLowerCase(),
      expected_head: input.expected_head?.toLowerCase() ?? null,
      dataset_version: input.dataset_version.trim(),
      operator: input.operator.trim(),
      reason: input.reason.trim(),
      payload: normalizedPayload,
    }
  }

  function parseRow(row) {
    try {
      const event = JSON.parse(row.event_json)
      if (
        !exactKeys(event, ['schema_version', 'event_id', 'sequence', 'recorded_at', 'request', 'attribution'])
        || event.schema_version !== 1
        || !isUuid(event.event_id)
        || !Number.isSafeInteger(event.sequence)
        || event.sequence < 1
        || event.sequence !== row.sequence
        || !isIsoTimestamp(event.recorded_at)
        || canonical(normalize(event.request)) !== canonical(event.request)
        || canonical(event.attribution) !== canonical({ operator: event.request.operator, verified: false })
        || event.request.request_id !== row.request_id
        || event.request.type !== row.type
        || event.request.object_id !== row.object_id
        || event.request.dataset_version !== row.dataset_version
        || digest(event.request) !== row.request_hash
        || digest(event) !== row.receipt
      ) {
        throw new Error('invalid event')
      }
      return { ...event, receipt: row.receipt }
    } catch {
      failLedger(500, 'INTEGRITY_FAILURE')
    }
  }

  function readStream(db, target, { followReferences = true } = {}) {
    const spec = recordTypes.get(target.type)
    const events = db.prepare('SELECT * FROM events WHERE type=? AND dataset_version=? AND object_id=? ORDER BY sequence')
      .all(target.type, target.dataset_version, target.object_id)
      .map(parseRow)

    const firstEntity = events.length > 0 && events[0].request.payload !== null
      ? getEntityId(spec, events[0].request.payload)
      : undefined

    if (events.some((event, index) => (
      event.request.expected_head !== (events[index - 1]?.event_id ?? null)
      || (index === 0 ? event.request.action !== 'record' : event.request.action === 'record' || events[index - 1].request.action === 'withdraw')
      || (index > 0 && event.request.payload !== null && getEntityId(spec, event.request.payload) !== firstEntity)
    ))) {
      failLedger(500, 'INTEGRITY_FAILURE')
    }

    if (typeof spec?.validateTransition === 'function') {
      for (let index = 0; index < events.length; index += 1) {
        const event = events[index]
        if (event.request.action === 'withdraw') continue
        const prevPayload = index === 0 ? null : events[index - 1].request.payload
        if (!spec.validateTransition(prevPayload, event.request.payload, event.request, events.slice(0, index))) {
          failLedger(500, 'INTEGRITY_FAILURE')
        }
      }
    }

    if (typeof spec?.validateStream === 'function' && !spec.validateStream(events, helpers)) {
      failLedger(500, 'INTEGRITY_FAILURE')
    }

    if (followReferences && typeof spec?.validateReferences === 'function') {
      for (const event of events) {
        const result = spec.validateReferences(db, event.request, event.sequence, helpers)
        if (result === false) failLedger(500, 'INTEGRITY_FAILURE')
      }
    }

    const last = events.at(-1) ?? null
    return {
      events,
      head: last?.event_id ?? null,
      current: last?.request.action === 'withdraw' ? null : last,
    }
  }

  const helpers = {
    ...baseHelpers,
    readStream,
  }

  function retry(db, req) {
    const row = db.prepare('SELECT * FROM events WHERE request_id=?').get(req.request_id)
    if (!row) return null
    const event = parseRow(row)
    if (!readStream(db, event.request).events.some(item => item.event_id === event.event_id && item.receipt === event.receipt)) {
      failLedger(500, 'INTEGRITY_FAILURE')
    }
    if (row.request_hash !== digest(req)) failLedger(409, 'REQUEST_CONFLICT')
    return { event, receipt: event.receipt }
  }

  return async request => {
    try {
      if (typeof path !== 'string' || !path.trim() || path.trim() === ':memory:') {
        failLedger(503, 'STORE_UNAVAILABLE')
      }

      if (request.method === 'GET') {
        const q = new URL(request.url).searchParams
        const target = {
          type: q.get('type'),
          dataset_version: q.get('dataset_version'),
          object_id: q.get('object_id'),
        }
        const entity = q.get('entity_id')
        const spec = recordTypes.get(target.type)
        if (
          [...q.keys()].some(key => !['type', 'dataset_version', 'object_id', 'entity_id'].includes(key) || q.getAll(key).length !== 1)
          || !spec
          || !isPathFreeText(target.dataset_version)
          || (target.object_id !== null && (!isUuid(target.object_id) || entity !== null))
          || (entity !== null && (!isPathFreeText(entity) || spec.allowEntityFilter === false))
        ) {
          failLedger(400, 'INVALID_REQUEST')
        }
        target.dataset_version = target.dataset_version.trim()
        if (target.object_id !== null) target.object_id = target.object_id.toLowerCase()

        const db = openAppendOnlyLedgerDb(path, false, dbOpts)
        if (!db) {
          return jsonResponse(
            target.object_id
              ? { events: [], head: null, current: null }
              : { items: [], type: target.type, dataset_version: target.dataset_version },
          )
        }
        try {
          if (target.object_id) return jsonResponse(readStream(db, target))
          const ids = db.prepare('SELECT DISTINCT object_id FROM events WHERE type=? AND dataset_version=? ORDER BY object_id')
            .all(target.type, target.dataset_version)
          const items = ids.map(({ object_id }) => ({ object_id, ...readStream(db, { ...target, object_id }) }))
            .filter(item => entity === null || getEntityId(spec, item.events[0]?.request.payload) === entity.trim())
            .map(({ object_id, head, current }) => ({ object_id, head, current }))
          return jsonResponse({ items, type: target.type, dataset_version: target.dataset_version })
        } finally {
          db.close()
        }
      }

      if (request.method !== 'POST') failLedger(405, 'METHOD_NOT_ALLOWED')

      let input
      try {
        if (Number(request.headers.get('content-length') ?? 0) > MAX_RECORD_BODY_BYTES) failLedger(413, 'REQUEST_TOO_LARGE')
        const bytes = await request.arrayBuffer()
        if (bytes.byteLength > MAX_RECORD_BODY_BYTES) failLedger(413, 'REQUEST_TOO_LARGE')
        input = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
      } catch (error) {
        if (error instanceof LedgerFailure) throw error
        failLedger(400, 'INVALID_JSON')
      }

      const req = normalize(input)
      const spec = recordTypes.get(req.type)

      let previous = { events: [], head: null, current: null }
      const existingDb = openAppendOnlyLedgerDb(path, false, dbOpts)
      if (existingDb) {
        try {
          const result = retry(existingDb, req)
          if (result) return jsonResponse(result)
          previous = readStream(existingDb, req)
        } finally {
          existingDb.close()
        }
      }

      if (previous.head !== req.expected_head || (req.action === 'record' ? previous.head !== null : previous.current === null)) {
        failLedger(409, 'HEAD_CONFLICT')
      }
      if (req.action !== 'record' && req.payload !== null
        && getEntityId(spec, req.payload) !== getEntityId(spec, previous.current.request.payload)) {
        failLedger(409, 'BINDING_UNVERIFIED')
      }
      if (typeof spec?.validateImportId === 'function') {
        await spec.validateImportId(req, helpers)
      }
      if (typeof spec?.verifySource === 'function') {
        await spec.verifySource(req, previous, options, helpers)
      }

      const db = openAppendOnlyLedgerDb(path, true, dbOpts)
      try {
        db.exec('BEGIN IMMEDIATE')
        const result = retry(db, req)
        if (result) {
          db.exec('COMMIT')
          return jsonResponse(result)
        }
        previous = readStream(db, req)
        if (previous.head !== req.expected_head || (req.action === 'record' ? previous.head !== null : previous.current === null)) {
          failLedger(409, 'HEAD_CONFLICT')
        }
        if (req.action !== 'record' && req.payload !== null
          && getEntityId(spec, req.payload) !== getEntityId(spec, previous.current.request.payload)) {
          failLedger(409, 'BINDING_UNVERIFIED')
        }
        if (typeof spec?.validateTransition === 'function' && req.action !== 'withdraw') {
          const ok = spec.validateTransition(previous.current?.request.payload ?? null, req.payload, req, previous.events)
          if (!ok) failLedger(409, spec.transitionConflictCode ?? 'LIFECYCLE_CONFLICT')
        }
        if (typeof spec?.validateStream === 'function' && req.action !== 'record' && req.payload !== null) {
          if (!spec.validateStream([...previous.events, { request: req }], helpers)) {
            failLedger(409, 'BINDING_UNVERIFIED')
          }
        }
        if (typeof spec?.validateReferences === 'function') {
          const refOk = await spec.validateReferences(db, req, null, helpers)
          if (refOk === false) failLedger(409, 'REFERENCE_CONFLICT')
        }

        const sequence = db.prepare('SELECT COALESCE(MAX(sequence),0)+1 AS n FROM events').get().n
        const event = {
          schema_version: 1,
          event_id: randomUUID(),
          sequence,
          recorded_at: options.now?.() ?? new Date().toISOString(),
          request: req,
          attribution: { operator: req.operator, verified: false },
        }
        if (!Number.isSafeInteger(sequence) || sequence < 1 || !isIsoTimestamp(event.recorded_at)) {
          failLedger(503, 'STORE_UNAVAILABLE')
        }
        const receipt = digest(event)
        db.prepare('INSERT INTO events VALUES (?,?,?,?,?,?,?,?)').run(
          sequence,
          req.request_id,
          digest(req),
          req.type,
          req.object_id,
          req.dataset_version,
          canonical(event),
          receipt,
        )
        db.exec('COMMIT')
        return jsonResponse({ event: { ...event, receipt }, receipt }, 201)
      } catch (error) {
        try { db.exec('ROLLBACK') } catch { /* ignore */ }
        throw error
      } finally {
        db.close()
      }
    } catch (error) {
      return jsonResponse(
        { error: error instanceof LedgerFailure ? error.code : 'STORE_UNAVAILABLE' },
        error instanceof LedgerFailure ? error.status : 503,
      )
    }
  }
}

export function createHumanDecisionsLedgerHandler(options = {}) {
  const path = resolveDbPath(options)
  const requireSourceVerification = options.requireSourceVerification !== false
  const dbOpts = { tableSql: DECISIONS_TABLE_SQL }

  const nonempty = value => isSafeText(value) && value.trim().length > 0

  function binding(value) {
    if (!isValidId(value?.hypothesis_id) || !Number.isSafeInteger(value?.revision) || value.revision < 1 || !nonempty(value?.dataset_version)) {
      failLedger(400, 'INVALID_BINDING')
    }
    return { hypothesis_id: value.hypothesis_id, revision: value.revision, dataset_version: value.dataset_version }
  }

  function normalized(value) {
    const keys = [
      'request_id', 'hypothesis_id', 'revision', 'dataset_version', 'expected_head',
      'decision', 'reason', 'operator', 'budget', 'override_reason', 'kind', 'change_reason',
    ]
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(k => !keys.includes(k))) {
      failLedger(400, 'INVALID_REQUEST')
    }
    const target = binding(value)
    if (value.kind === 'withdrawal') {
      const allowed = ['request_id', 'hypothesis_id', 'revision', 'dataset_version', 'expected_head', 'kind', 'change_reason', 'operator']
      if (
        Object.keys(value).some(k => !allowed.includes(k))
        || !isValidId(value.request_id)
        || !isValidId(value.expected_head)
        || !nonempty(value.change_reason)
        || !nonempty(value.operator)
      ) {
        failLedger(400, 'INVALID_REQUEST')
      }
      return {
        request_id: value.request_id,
        ...target,
        expected_head: value.expected_head,
        kind: value.kind,
        change_reason: value.change_reason.trim(),
        operator: value.operator.trim(),
      }
    }
    if (
      !isValidId(value.request_id)
      || (value.expected_head !== null && !isValidId(value.expected_head))
      || !['selected', 'deferred', 'rejected'].includes(value.decision)
      || !nonempty(value.reason)
      || !nonempty(value.operator)
      || !Number.isSafeInteger(value.budget)
      || value.budget < 0
      || !(value.override_reason === null || isSafeText(value.override_reason))
    ) {
      failLedger(400, 'INVALID_REQUEST')
    }
    if (value.kind !== undefined && (value.kind !== 'correction' || !isValidId(value.expected_head) || !nonempty(value.change_reason))) {
      failLedger(400, 'INVALID_REQUEST')
    }
    if (value.kind === undefined && value.change_reason !== undefined) {
      failLedger(400, 'INVALID_REQUEST')
    }
    return {
      request_id: value.request_id,
      ...target,
      expected_head: value.expected_head,
      decision: value.decision,
      reason: value.reason.trim(),
      operator: value.operator.trim(),
      budget: value.budget,
      override_reason: value.override_reason?.trim() || null,
      ...(value.kind === 'correction' ? { kind: value.kind, change_reason: value.change_reason.trim() } : {}),
    }
  }

  function parseRow(row) {
    let event
    try {
      event = JSON.parse(row.event_json)
    } catch {
      failLedger(500, 'INTEGRITY_FAILURE')
    }
    try {
      const eventKeys = [
        'schema_version', 'event_id', 'request_id', 'hypothesis_id', 'revision',
        'dataset_version', 'kind', 'sequence', 'recorded_at', 'expected_head',
        'attribution', 'vanished', 'request',
      ]
      if (
        !exactKeys(event, eventKeys)
        || !Number.isSafeInteger(event.sequence)
        || event.sequence < 1
        || event.schema_version !== 1
        || event.kind !== (event.request?.kind ?? 'decision')
        || !isValidId(event.event_id)
        || !nonempty(event.recorded_at)
        || ![true, false, null].includes(event.vanished)
        || canonical(normalized(event.request)) !== canonical(event.request)
        || event.expected_head !== event.request.expected_head
        || canonical(event.attribution) !== canonical({ operator: event.request.operator, verified: false })
        || (event.vanished === true && event.request.decision === 'selected' && !event.request.override_reason)
        || event.sequence !== row.sequence
        || event.request_id !== row.request_id
        || event.hypothesis_id !== row.hypothesis_id
        || event.revision !== row.revision
        || event.dataset_version !== row.dataset_version
        || digest(event) !== row.receipt
        || digest(event.request) !== row.request_hash
        || event.request.request_id !== event.request_id
        || event.request.hypothesis_id !== event.hypothesis_id
        || event.request.revision !== event.revision
        || event.request.dataset_version !== event.dataset_version
      ) {
        throw new Error('bad record')
      }
    } catch {
      failLedger(500, 'INTEGRITY_FAILURE')
    }
    return { ...event, receipt: row.receipt }
  }

  function read(db, target) {
    const rows = db.prepare('SELECT * FROM events WHERE hypothesis_id=? AND revision=? AND dataset_version=? ORDER BY sequence')
      .all(target.hypothesis_id, target.revision, target.dataset_version)
    const events = rows.map(parseRow)
    if (events.some((event, index) => event.expected_head !== (events[index - 1]?.event_id ?? null))) {
      failLedger(500, 'INTEGRITY_FAILURE')
    }
    if (events.some((event, index) => ['correction', 'withdrawal'].includes(event.kind) && (!events[index - 1] || events[index - 1].kind === 'withdrawal'))) {
      failLedger(500, 'INTEGRITY_FAILURE')
    }
    const last = events.at(-1) ?? null
    return { events, head: last?.event_id ?? null, current: last?.kind === 'withdrawal' ? null : last }
  }

  const helpers = {
    canonical,
    digest,
    LedgerFailure,
    fail: failLedger,
    failLedger,
    isValidId,
    isSafeText,
    nonempty,
    options,
  }

  async function resolveVanished(req) {
    if (typeof options.verifySource === 'function') {
      const result = await options.verifySource(req, options, helpers)
      const vanished = result === undefined ? null : result
      if (![true, false, null].includes(vanished)) failLedger(503, 'SOURCE_UNAVAILABLE')
      if (vanished === true && req.decision === 'selected' && !req.override_reason) {
        failLedger(400, 'OVERRIDE_REQUIRED')
      }
      return vanished
    }
    if (requireSourceVerification) failLedger(503, 'SOURCE_UNAVAILABLE')
    return null
  }

  return async request => {
    try {
      if (typeof path !== 'string' || path.trim() === '' || path.trim() === ':memory:') {
        failLedger(503, 'STORE_UNAVAILABLE')
      }
      if (request.method === 'GET') {
        const q = new URL(request.url).searchParams
        const target = binding({
          hypothesis_id: q.get('hypothesis_id'),
          revision: Number(q.get('revision')),
          dataset_version: q.get('dataset_version'),
        })
        const db = openAppendOnlyLedgerDb(path, false, dbOpts)
        if (!db) return jsonResponse({ events: [], head: null, current: null })
        try {
          return jsonResponse(read(db, target))
        } finally {
          db.close()
        }
      }
      if (request.method !== 'POST') failLedger(405, 'METHOD_NOT_ALLOWED')

      let input
      try {
        input = await request.json()
      } catch {
        failLedger(400, 'INVALID_JSON')
      }
      const req = normalized(input)
      const requestHash = digest(req)

      let db = openAppendOnlyLedgerDb(path, true, dbOpts)
      try {
        const existing = db.prepare('SELECT * FROM events WHERE request_id=?').get(req.request_id)
        if (existing) {
          if (existing.request_hash !== requestHash) failLedger(409, 'REQUEST_CONFLICT')
          const event = parseRow(existing)
          return jsonResponse({ event, receipt: event.receipt }, 200)
        }
      } finally {
        db.close()
      }

      const vanished = await resolveVanished(req)

      db = openAppendOnlyLedgerDb(path, true, dbOpts)
      try {
        db.exec('BEGIN IMMEDIATE')
        const existing = db.prepare('SELECT * FROM events WHERE request_id=?').get(req.request_id)
        if (existing) {
          if (existing.request_hash !== requestHash) failLedger(409, 'REQUEST_CONFLICT')
          const event = parseRow(existing)
          db.exec('COMMIT')
          return jsonResponse({ event, receipt: event.receipt }, 200)
        }
        const previous = read(db, req)
        if (previous.head !== req.expected_head || (['correction', 'withdrawal'].includes(req.kind) && previous.current === null)) {
          failLedger(409, 'HEAD_CONFLICT')
        }
        const sequence = db.prepare('SELECT COALESCE(MAX(sequence),0)+1 AS n FROM events').get().n
        const event = {
          schema_version: 1,
          event_id: randomUUID(),
          request_id: req.request_id,
          hypothesis_id: req.hypothesis_id,
          revision: req.revision,
          dataset_version: req.dataset_version,
          kind: req.kind ?? 'decision',
          sequence,
          recorded_at: options.now?.() ?? new Date().toISOString(),
          expected_head: req.expected_head,
          attribution: { operator: req.operator, verified: false },
          vanished,
          request: req,
        }
        const receipt = digest(event)
        db.prepare('INSERT INTO events VALUES (?,?,?,?,?,?,?,?)').run(
          sequence,
          req.request_id,
          requestHash,
          req.hypothesis_id,
          req.revision,
          req.dataset_version,
          canonical(event),
          receipt,
        )
        db.exec('COMMIT')
        return jsonResponse({ event: { ...event, receipt }, receipt }, 201)
      } catch (error) {
        try { db.exec('ROLLBACK') } catch { /* ignore */ }
        throw error
      } finally {
        db.close()
      }
    } catch (error) {
      return jsonResponse(
        { error: error instanceof LedgerFailure ? error.code : 'STORE_UNAVAILABLE' },
        error instanceof LedgerFailure ? error.status : 503,
      )
    }
  }
}
