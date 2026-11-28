/**
 * Local review bridge: freeze a canvas snapshot, share it with one opaque
 * token, and serve a static read-only copy.
 *
 * The bridge is disabled unless the local review mode enables it. It never
 * touches raw data or the registry, never calls a model, and only writes under
 * the fixed review store root.
 */
import { userInfo } from 'node:os'

import { ApiError, getJson } from './http-client.mjs'
import { SnapshotError, buildManifest, finalizeDraft, sha256, summarizeIssues } from './review-snapshot.mjs'
import { createReviewStore, isSnapshotId, ulid } from './review-store.mjs'
import { diffRecord, renderEvidenceCsv, renderManifestJson, renderReviewHtml } from './review-render.mjs'

export const PREFIX = '/review-bridge/api'
const TRUSTED_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])
const MAX_BODY_BYTES = 8 * 1024 * 1024
const DIFF_MAX_RECORDS = 50

function hostnameOf(req) {
  const host = typeof req.headers?.host === 'string' ? req.headers.host : ''
  try {
    return new URL('http://' + host).hostname.toLowerCase()
  } catch {
    return host.replace(/:\d+$/, '').toLowerCase()
  }
}

function trusted(req) {
  return TRUSTED_HOSTS.has(hostnameOf(req))
}

function send(res, status, body, headers = {}) {
  const payload = typeof body === 'string' ? body : JSON.stringify(body)
  res.writeHead(status, {
    'content-type': typeof body === 'string' ? 'text/html; charset=utf-8' : 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    ...headers,
  })
  res.end(payload)
}

function fail(res, status, code, message, issues = []) {
  send(res, status, { error: message, code, issues })
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const type = String(req.headers?.['content-type'] ?? '').split(';')[0].trim().toLowerCase()
    if (type !== 'application/json') {
      reject(Object.assign(new Error('content-type must be application/json'), { status: 415, code: 'UNSUPPORTED_MEDIA_TYPE' }))
      return
    }
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('request body too large'), { status: 413, code: 'PAYLOAD_TOO_LARGE' }))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        reject(Object.assign(new Error('body is not valid JSON'), { status: 400, code: 'INVALID_JSON' }))
      }
    })
    req.on('error', reject)
  })
}

function sameOrigin(req) {
  const origin = req.headers?.origin
  if (origin === undefined || origin === '') return true
  try {
    return new URL(origin).host === req.headers?.host
  } catch {
    return false
  }
}

function crossSite(req) {
  return String(req.headers?.['sec-fetch-site'] ?? '').toLowerCase() === 'cross-site'
}

function readOnlyHeaders() {
  return {
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; img-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    'x-frame-options': 'DENY',
    'referrer-policy': 'no-referrer',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  }
}

async function currentDataset(options) {
  try {
    const payload = await getJson(options.baseUrl, '/api/v1/dataset/overview', {}, {
      fetchImpl: options.fetchImpl,
      timeoutMs: options.timeoutMs ?? 5_000,
      toolName: 'review dataset version',
    })
    return typeof payload?.dataset_version === 'string' ? payload.dataset_version : null
  } catch {
    return null
  }
}

function hostActor(bodyActor) {
  let osUser = null
  try {
    osUser = userInfo().username
  } catch {
    osUser = null
  }
  const signedAs = typeof bodyActor?.signedAs === 'string' && bodyActor.signedAs.trim() !== ''
    ? bodyActor.signedAs.trim()
    : null
  const role = typeof bodyActor?.role === 'string' && bodyActor.role.trim() !== '' ? bodyActor.role.trim() : null
  return {
    osUser,
    signedAs,
    signedAsSource: signedAs === null ? 'os_user' : 'manual',
    role,
  }
}

function versionsOf(options) {
  return {
    dsh: options.versions?.dsh ?? 'unknown',
    thoughtdag: options.versions?.thoughtdag ?? 'unknown',
    relationPlugin: options.versions?.relationPlugin ?? 'unknown',
    validator: options.versions?.validator ?? 'unknown',
    pipeline: options.versions?.pipeline ?? 'unknown',
  }
}

function hasCitableLive(body) {
  return (body.evidence ?? []).some((record) => record.citable === true
    && record.fixture !== true
    && record.provenance?.fixture !== true)
}

function recordPair(record) {
  const pair = record?.provenance?.pair ?? record?.payload?.pair
  if (pair?.src && pair?.dst) return pair
  const direct = Array.isArray(record?.payload?.direct?.edges) ? record.payload.direct.edges[0] : null
  if (direct?.src && direct?.dst) return direct
  const relation = Array.isArray(record?.payload?.relations) ? record.payload.relations[0] : null
  const edge = relation?.edge ?? relation
  if (edge?.src && edge?.dst) return edge
  return null
}

async function currentStats(record, options) {
  const pair = recordPair(record)
  if (!pair || record.fixture === true || record.provenance?.fixture === true) {
    return { status: record.fixture === true ? 'fixture' : 'not_checkable' }
  }
  if (record.validation?.state !== 'validated' && record.validation?.state !== 'repaired') {
    return { status: 'not_citable' }
  }
  try {
    const bundle = await getJson(options.baseUrl, '/api/v1/evidence-bundle', {
      src_type: pair.src.type,
      src_id: pair.src.id,
      dst_type: pair.dst.type,
      dst_id: pair.dst.id,
      ...(record.condition ? { condition: record.condition } : {}),
    }, {
      fetchImpl: options.fetchImpl,
      timeoutMs: 2_000,
      toolName: 'review diff bundle',
    })
    const edge = bundle?.direct?.edges?.[0]
    if (!edge) return { status: 'missing' }
    const evidence = edge.evidence ?? {}
    const confidence = edge.confidence ?? { level: 'unknown' }
    return {
      status: 'ok',
      stats: {
        statName: evidence.stat_name,
        estimate: evidence.stat_value,
        nEff: evidence.n_eff,
        pAdj: evidence.p_adj,
        q: null,
        condition: evidence.condition,
        analysisId: evidence.analysis_id,
        confidence,
      },
    }
  } catch {
    return { status: 'not_checkable' }
  }
}

async function diffSnapshot(body, options) {
  const current = await currentDataset(options)
  if (current === null) {
    return { status: 'unknown', currentDatasetVersion: null, checkedAt: new Date().toISOString(), records: [], truncated: false, reason: 'DIFF_UNAVAILABLE' }
  }
  const inside = current === body.dataset?.version
  const records = (body.evidence ?? []).slice(0, DIFF_MAX_RECORDS)
  const results = []
  for (const record of records) {
    const checked = await currentStats(record, options)
    if (checked.status === 'ok') {
      results.push({ ...checked, ...diffRecord(record, checked.stats) })
    } else {
      results.push({ recordId: record.id, status: checked.status })
    }
  }
  return {
    status: inside ? 'current' : 'stale',
    currentDatasetVersion: current,
    checkedAt: new Date().toISOString(),
    records: results,
    truncated: (body.evidence ?? []).length > DIFF_MAX_RECORDS,
  }
}

export function createReviewBridge(options = {}) {
  const enabled = options.enabled === true
  const store = options.store ?? createReviewStore({
    root: options.root ?? options.reviewStoreRoot ?? process.env.PHYTORY_REVIEW_STORE ?? process.env.GENIEYUMI_REVIEW_STORE,
  })
  const now = options.now ?? (() => new Date().toISOString())

  return async function reviewBridge(req, res) {
    if (!enabled) {
      fail(res, 404, 'REVIEW_DISABLED', 'review mode is not enabled')
      return
    }
    if (!trusted(req)) {
      fail(res, 403, 'UNTRUSTED_HOST', 'untrusted Host header')
      return
    }
    const url = new URL(req.url ?? '/', 'http://dsh.local')
    const path = url.pathname.slice(PREFIX.length)
    const method = req.method ?? 'GET'

    try {
      const shareRevoke = /^\/snapshots\/[^/]+\/(share|revoke)$/.test(path)
      if ((path === '/snapshots' && method !== 'POST' && method !== 'GET')
        || (shareRevoke && method !== 'POST')) {
        fail(res, 405, 'READ_ONLY', 'only GET/POST are accepted on this route')
        return
      }
      const writeRoute = (path === '/snapshots' && method === 'POST') || shareRevoke
      if (writeRoute && (!sameOrigin(req) || crossSite(req))) {
        fail(res, 403, 'UNTRUSTED_ORIGIN', 'origin check failed')
        return
      }

      if (path === '/snapshots' && method === 'POST') {
        const body = await readJson(req)
        const draft = body?.draft
        const datasetVersion = await currentDataset(options)
        if (datasetVersion === null) {
          fail(res, 503, 'DATASET_UNAVAILABLE', 'dataset API is unreachable; refusing to freeze without a dataset version')
          return
        }
        const actor = hostActor(body?.actor)
        if (actor.osUser === null && actor.signedAs === null) {
          fail(res, 400, 'ACTOR_REQUIRED', 'OS user or a manual signature is required')
          return
        }
        let finalized
        try {
          finalized = finalizeDraft(draft, {
            id: ulid(Date.now(), options.random),
            createdAt: now(),
            actor,
            dataset: { version: datasetVersion, genomeBuild: options.genomeBuild ?? 'unknown' },
            versions: versionsOf(options),
          })
        } catch (error) {
          if (error instanceof SnapshotError) {
            fail(res, error.code === 'ABSOLUTE_PATH_LEAK' ? 422 : 400, error.code, error.message, error.issues)
            return
          }
          throw error
        }
        const hash = sha256(finalized.serialized)
        const manifest = buildManifest(finalized.body, hash)
        const saved = await store.writeSnapshot(finalized.serialized, manifest)
        send(res, 201, {
          id: saved.id,
          hash,
          hashAlgorithm: 'sha256',
          createdAt: finalized.body.createdAt,
          actor: finalized.body.actor,
          dataset: finalized.body.dataset,
          scope: finalized.body.scope,
          bytes: Buffer.byteLength(finalized.serialized, 'utf8'),
          previewUrl: `${PREFIX}/snapshots/${saved.id}/preview`,
        })
        return
      }

      if (path === '/snapshots' && method === 'GET') {
        const project = url.searchParams.get('project')
        if (!project) {
          fail(res, 400, 'INVALID_SNAPSHOT', 'project is required')
          return
        }
        send(res, 200, { items: await store.listSnapshots(project) })
        return
      }

      const share = /^\/snapshots\/([^/]+)\/share$/.exec(path)
      if (share && method === 'POST') {
        const id = share[1]
        const read = await store.readSnapshot(id)
        if (!hasCitableLive(read.body)) {
          fail(res, 422, 'NO_CITABLE_EVIDENCE', 'sharing requires at least one citable live record')
          return
        }
        const body = await readJson(req)
        const submitted = hostActor(body?.actor)
        const result = await store.share(id, {
          mode: body?.mode,
          expectedActiveCount: body?.expectedActiveCount,
          expectedAccessRevision: body?.expectedAccessRevision,
          actor: submitted.signedAs ?? submitted.osUser,
          role: submitted.role,
          note: typeof body?.note === 'string' ? body.note.slice(0, 500) : null,
          method: submitted.signedAs === null ? 'os_user' : 'manual',
        })
        send(res, 200, {
          token: result.token,
          url: `${PREFIX}/reviews/${id}?token=${result.token}`,
          submission: result.ledger.submission,
        })
        return
      }

      const revoke = /^\/snapshots\/([^/]+)\/revoke$/.exec(path)
      if (revoke && method === 'POST') {
        const body = await readJson(req)
        const ledger = await store.revoke(revoke[1], {
          expectedActiveCount: body?.expectedActiveCount,
          expectedAccessRevision: body?.expectedAccessRevision,
        })
        send(res, 200, { ok: true, revocation: ledger.revocation })
        return
      }

      const preview = /^\/snapshots\/([^/]+)\/preview$/.exec(path)
      if (preview && (method === 'GET' || method === 'HEAD')) {
        const read = await store.readSnapshot(preview[1])
        const diff = await diffSnapshot(read.body, options)
        send(res, 200, renderReviewHtml(read.body, read.manifest, diff), readOnlyHeaders())
        return
      }

      const review = /^\/reviews\/([^/]+)(\/snapshot\.json|\/manifest\.json|\/evidence\.csv|\/diff)?$/.exec(path)
      if (review && (method === 'GET' || method === 'HEAD')) {
        const id = review[1]
        const suffix = review[2] ?? ''
        if (!isSnapshotId(id)) {
          fail(res, 404, 'TOKEN_INVALID', 'link unavailable')
          return
        }
        const ledger = await store.verifyToken(id, url.searchParams.get('token'))
        if (ledger === null) {
          fail(res, 404, 'TOKEN_INVALID', 'link unavailable')
          return
        }
        const read = await store.readSnapshot(id)
        if (suffix === '/snapshot.json') {
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', ...readOnlyHeaders() })
          res.end(read.serialized)
          return
        }
        if (suffix === '/manifest.json') {
          send(res, 200, renderManifestJson(read.manifest), readOnlyHeaders())
          return
        }
        if (suffix === '/evidence.csv') {
          res.writeHead(200, {
            'content-type': 'text/csv; charset=utf-8',
            'content-disposition': `attachment; filename="${id}-evidence.csv"`,
            ...readOnlyHeaders(),
          })
          res.end(`\uFEFF${renderEvidenceCsv(read.body)}`)
          return
        }
        if (suffix === '/diff') {
          send(res, 200, await diffSnapshot(read.body, options), readOnlyHeaders())
          return
        }
        const diff = await diffSnapshot(read.body, options)
        send(res, 200, renderReviewHtml(read.body, read.manifest, diff), readOnlyHeaders())
        return
      }

      fail(res, 404, 'NOT_FOUND', 'not found')
    } catch (error) {
      if (error instanceof SnapshotError) {
        fail(res, error.status ?? 400, error.code, error.message, error.issues)
        return
      }
      if (error instanceof ApiError) {
        fail(res, 502, 'STORE_UNAVAILABLE', error.message)
        return
      }
      fail(res, error?.status ?? 500, error?.code ?? 'STORE_UNAVAILABLE', error instanceof Error ? error.message : String(error))
    }
  }
}

/** Register only in local review mode; the default web profile registers no
 *  review write route. */
export function registerReviewBridge(ctx, options = {}) {
  if (options.enableReviewBridge !== true) return
  ctx.inject(['webServer'], (scope) => {
    const handler = createReviewBridge({ ...options, enabled: true })
    scope.effect(
      () => scope.webServer.register({ kind: 'prefix', path: PREFIX, handler }),
      'phytory: review bridge',
    )
  })
}
