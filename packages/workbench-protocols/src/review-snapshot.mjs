/**
 * CanvasReviewSnapshot v1: the immutable, host-owned review artifact.
 *
 * The client sends a draft (project + graph + evidence + exclusions); the host
 * owns the id, clock, actor, dataset/versions, counts and hash. Body bytes are
 * written once and never rewritten; the hash lives in a separate manifest.
 */
import { createHash } from 'node:crypto'

export const SNAPSHOT_SCHEMA = 'genieyumi.canvas-review-snapshot/1'
export const DRAFT_SCHEMA = 'genieyumi.canvas-review-draft/1'
export const PROJECTION_VERSION = 1

export const LIMITS = {
  bodyBytes: 8 * 1024 * 1024,
  nodes: 2000,
  edges: 4000,
  records: 500,
  rawBytes: 256 * 1024,
  freeTextBytes: 64 * 1024,
}

const FORBIDDEN_KEYS = new Set([
  'agentCwd', 'agentGuard', 'sourceSession', 'provenanceSessions', 'archived',
  'attachments', 'materials', 'trace', 'workspace', 'sessionStore', 'position',
  'style', 'layout', 'filePath', 'filePaths', 'storePath',
])

const NESTED_FORBIDDEN_KEYS = new Set([
  'agentCwd', 'agentGuard', 'sourceSession', 'provenanceSessions', 'workspace',
  'sessionStore', 'filePath', 'filePaths', 'storePath', 'attachments',
])

const NODE_KEYS = new Set(['id', 'type', 'title', 'question', 'answer', 'evidenceSummary', 'evidenceId', 'createdAt'])
const EDGE_KEYS = new Set(['id', 'source', 'target', 'kind'])
const EVIDENCE_KEYS = new Set(['id', 'kind', 'schemaVersion', 'datasetVersion', 'condition', 'subject', 'payload', 'stats', 'labels', 'queryDirection', 'searched', 'hypothesis', 'fixture', 'caveats', 'citation', 'provenance', 'validation', 'summary', 'narration', 'findingKey', 'turn', 'branch', 'attemptCount', 'citable', 'staleAtFreeze', 'capturedAt'])

const PATH_PATTERNS = [
  ['/Users/', /\/Users\//i],
  ['/home/', /\/home\//i],
  ['/Volumes/', /\/Volumes\//i],
  ['/private/', /\/private\//i],
  ['/var/folders/', /\/var\/folders\//i],
  ['file://', /file:\/\//i],
  ['Windows user path', /(?:^|[^A-Za-z])[A-Za-z]:[\\/]Users[\\/]/i],
  ['Windows UNC user path', /\\\\[^\\\s]+\\Users\\/i],
]

export class SnapshotError extends Error {
  constructor(code, message, issues = []) {
    super(message)
    this.name = 'SnapshotError'
    this.code = code
    this.issues = issues
  }
}

export function citable(record) {
  if (record?.fixture === true || record?.provenance?.fixture === true) return false
  const state = record?.validation?.state
  return state === 'validated' || state === 'repaired'
}

function issue(path, code, message) {
  return { path, code, message }
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function text(value) {
  return typeof value === 'string' ? value : ''
}

function byteLength(value) {
  return Buffer.byteLength(JSON.stringify(value ?? null), 'utf8')
}

function checkKeys(value, allowed, path, issues) {
  if (!isObject(value)) return
  for (const key of Object.keys(value)) {
    const fieldPath = path === '' ? key : `${path}.${key}`
    if (allowed !== null && !allowed.has(key)) {
      issues.push(issue(fieldPath, 'UNKNOWN_FIELD', `unexpected field ${key}`))
    }
    if (FORBIDDEN_KEYS.has(key)) {
      issues.push(issue(fieldPath, 'FORBIDDEN_FIELD', `${key} is runtime metadata and cannot enter a snapshot`))
    }
  }
}

function collectForbiddenKeys(value, path, issues) {
  if (Array.isArray(value)) {
    value.forEach((item, index) => collectForbiddenKeys(item, `${path}[${index}]`, issues))
    return
  }
  if (!isObject(value)) return
  for (const [key, item] of Object.entries(value)) {
    const child = path === '' ? key : `${path}.${key}`
    if (NESTED_FORBIDDEN_KEYS.has(key)) {
      issues.push(issue(child, 'FORBIDDEN_FIELD', `${key} is runtime metadata and cannot enter a snapshot`))
    }
    collectForbiddenKeys(item, child, issues)
  }
}

function checkSizes(value, path, issues) {
  if (typeof value === 'string') {
    if (Buffer.byteLength(value, 'utf8') > LIMITS.freeTextBytes) {
      issues.push(issue(path, 'PAYLOAD_TOO_LARGE', `free text exceeds ${LIMITS.freeTextBytes} bytes`))
    }
    return
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => checkSizes(item, `${path}[${index}]`, issues))
    return
  }
  if (isObject(value)) {
    for (const [key, item] of Object.entries(value)) checkSizes(item, `${path}.${key}`, issues)
  }
}

function checkRecord(record, index, issues) {
  const path = `evidence[${index}]`
  if (!isObject(record)) {
    issues.push(issue(path, 'INVALID_EVIDENCE', 'record must be an object'))
    return
  }
  checkKeys(record, EVIDENCE_KEYS, path, issues)
  if (typeof record.id !== 'string' || record.id === '') {
    issues.push(issue(`${path}.id`, 'INVALID_EVIDENCE', 'record id is required'))
  }
  if (typeof record.kind !== 'string' || record.kind === '') {
    issues.push(issue(`${path}.kind`, 'INVALID_EVIDENCE', 'record kind is required'))
  }
  const raw = record.validation?.attempts
  if (Array.isArray(raw)) {
    raw.forEach((attempt, attemptIndex) => {
      if (byteLength(attempt?.raw) > LIMITS.rawBytes) {
        issues.push(issue(`${path}.validation.attempts[${attemptIndex}].raw`, 'PAYLOAD_TOO_LARGE', `raw attempt exceeds ${LIMITS.rawBytes} bytes`))
      }
    })
  }
  if (record.payload !== undefined && record.payload !== null && !isObject(record.payload)) {
    issues.push(issue(`${path}.payload`, 'INVALID_EVIDENCE', 'payload must be an object'))
  }
  for (const key of ['payload', 'provenance', 'subject', 'stats', 'labels']) {
    collectForbiddenKeys(record[key], `${path}.${key}`, issues)
  }
}

/** Validate the client draft. Host-owned fields are ignored; counts are never
 *  trusted. Returns issues rather than throwing so the preview can name every
 *  offending field path. */
export function validateDraft(draft) {
  const issues = []
  if (!isObject(draft)) {
    return [issue('', 'INVALID_SNAPSHOT', 'draft must be an object')]
  }
  if (draft.schema !== DRAFT_SCHEMA) {
    issues.push(issue('schema', 'INVALID_SNAPSHOT', `expected ${DRAFT_SCHEMA}`))
  }
  checkKeys(draft, new Set(['schema', 'project', 'graph', 'evidence', 'exclusions', 'redactions']), '', issues)

  const project = draft.project
  if (!isObject(project) || typeof project.id !== 'string' || project.id === '') {
    issues.push(issue('project.id', 'INVALID_SNAPSHOT', 'project id is required'))
  } else {
    checkKeys(project, new Set(['id', 'name', 'kind']), 'project', issues)
  }

  const graph = draft.graph
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : []
  const edges = Array.isArray(graph?.edges) ? graph.edges : []
  if (!isObject(graph) || !Array.isArray(graph?.nodes) || !Array.isArray(graph?.edges)) {
    issues.push(issue('graph', 'INVALID_SNAPSHOT', 'graph nodes and edges must be arrays'))
  }
  if (nodes.length > LIMITS.nodes) issues.push(issue('graph.nodes', 'PAYLOAD_TOO_LARGE', `more than ${LIMITS.nodes} nodes`))
  if (edges.length > LIMITS.edges) issues.push(issue('graph.edges', 'PAYLOAD_TOO_LARGE', `more than ${LIMITS.edges} edges`))

  const evidence = Array.isArray(draft.evidence) ? draft.evidence : []
  if (!Array.isArray(draft.evidence)) {
    issues.push(issue('evidence', 'INVALID_SNAPSHOT', 'evidence must be an array'))
  }
  if (evidence.length > LIMITS.records) issues.push(issue('evidence', 'PAYLOAD_TOO_LARGE', `more than ${LIMITS.records} records`))
  if (evidence.length === 0) issues.push(issue('evidence', 'NO_EVIDENCE', 'a snapshot needs at least one EvidenceRecord'))

  const evidenceIds = new Set()
  evidence.forEach((record, index) => {
    checkRecord(record, index, issues)
    if (isObject(record) && typeof record.id === 'string') {
      if (evidenceIds.has(record.id)) issues.push(issue(`evidence[${index}].id`, 'INVALID_EVIDENCE', 'duplicate record id'))
      evidenceIds.add(record.id)
    }
  })

  nodes.forEach((node, index) => {
    if (!isObject(node)) {
      issues.push(issue(`graph.nodes[${index}]`, 'INVALID_SNAPSHOT', 'node must be an object'))
      return
    }
    checkKeys(node, NODE_KEYS, `graph.nodes[${index}]`, issues)
    if (typeof node.id !== 'string' || node.id === '') {
      issues.push(issue(`graph.nodes[${index}].id`, 'INVALID_SNAPSHOT', 'node id is required'))
    }
    const evidenceBearing = typeof node.evidenceId === 'string' && node.evidenceId !== ''
      || typeof node.evidenceSummary === 'string' && node.evidenceSummary !== ''
    if (evidenceBearing && !evidenceIds.has(node.evidenceId)) {
      issues.push(issue(`graph.nodes[${index}].evidenceId`, 'EVIDENCE_RECORD_MISSING', 'evidence-bearing node has no record in evidence[]'))
    }
  })

  edges.forEach((edge, index) => {
    if (!isObject(edge)) {
      issues.push(issue(`graph.edges[${index}]`, 'INVALID_SNAPSHOT', 'edge must be an object'))
      return
    }
    checkKeys(edge, EDGE_KEYS, `graph.edges[${index}]`, issues)
    for (const key of ['id', 'source', 'target']) {
      if (typeof edge[key] !== 'string' || edge[key] === '') {
        issues.push(issue(`graph.edges[${index}].${key}`, 'INVALID_SNAPSHOT', `${key} is required`))
      }
    }
  })

  const nodeIds = new Set(nodes.map((node) => node?.id).filter((id) => typeof id === 'string'))
  edges.forEach((edge, index) => {
    if (!nodeIds.has(edge?.source) || !nodeIds.has(edge?.target)) {
      issues.push(issue(`graph.edges[${index}]`, 'INVALID_SNAPSHOT', 'edge endpoint is not in the snapshot'))
    }
  })

  checkSizes(draft, '', issues)
  if (byteLength(draft) > LIMITS.bodyBytes) {
    issues.push(issue('', 'PAYLOAD_TOO_LARGE', `draft exceeds ${LIMITS.bodyBytes} bytes`))
  }
  return issues
}

function collectPathFindings(value, path, out) {
  if (typeof value === 'string') {
    for (const [label, pattern] of PATH_PATTERNS) {
      if (pattern.test(value) && !out.some((item) => item.path === path && item.pattern === label)) {
        out.push({ path: path || '(root)', pattern: label })
      }
    }
    return
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => collectPathFindings(item, `${path}[${index}]`, out))
    return
  }
  if (isObject(value)) {
    for (const [key, item] of Object.entries(value)) {
      collectPathFindings(item, path === '' ? key : `${path}.${key}`, out)
    }
  }
}

export function scanSensitivePaths(value) {
  const findings = []
  collectPathFindings(value, '', findings)
  return findings
}

function sortedUnique(values) {
  return [...new Set(values.filter((value) => typeof value === 'string' && value !== ''))].sort()
}

function recordVersion(record) {
  return text(record?.datasetVersion ?? record?.provenance?.datasetVersion) || 'not_recorded'
}

function findingKeyOf(record, index) {
  return text(record?.findingKey) || text(record?.id) || `record-${index}`
}

/**
 * Add host-owned fields and recompute every count. The draft cannot set id,
 * time, actor, dataset, versions or scope; any such field is ignored.
 */
export function finalizeDraft(draft, host) {
  const issues = validateDraft(draft)
  if (issues.length > 0) {
    throw new SnapshotError('INVALID_SNAPSHOT', 'draft failed validation', issues)
  }
  const actor = host?.actor
  if (!isObject(actor) || (text(actor.osUser) === '' && text(actor.signedAs) === '')) {
    throw new SnapshotError('ACTOR_REQUIRED', 'an OS user or a manual signature is required')
  }
  const dataset = host?.dataset
  if (!isObject(dataset) || !/^ds\d{8}\.\d+$/.test(text(dataset.version))) {
    throw new SnapshotError('DATASET_UNAVAILABLE', 'the snapshot must record the current dataset version')
  }

  const records = draft.evidence.map((record) => ({
    ...record,
    citable: citable(record),
    staleAtFreeze: (recordVersion(record) !== 'not_recorded' && recordVersion(record) !== dataset.version)
      || record?.provenance?.staleness === 'stale',
  }))
  const graph = {
    nodes: draft.graph.nodes.map((node) => ({ ...node })),
    edges: draft.graph.edges.map((edge) => ({ ...edge })),
  }
  const body = {
    schema: SNAPSHOT_SCHEMA,
    id: host.id,
    createdAt: host.createdAt,
    actor: {
      osUser: text(actor.osUser) || null,
      signedAs: text(actor.signedAs) || null,
      signedAsSource: actor.signedAsSource === 'manual' ? 'manual' : 'os_user',
      role: text(actor.role) || null,
      auth: null,
    },
    project: {
      id: draft.project.id,
      name: text(draft.project.name) || null,
      kind: text(draft.project.kind) || 'canvas',
    },
    dataset: {
      version: dataset.version,
      genomeBuild: text(dataset.genomeBuild) || 'unknown',
      recordVersions: sortedUnique(records.map(recordVersion)),
      capturedAt: host.createdAt,
    },
    analysisIds: sortedUnique(records.map((record) => record?.provenance?.analysisId ?? record?.stats?.analysisId)),
    scope: {
      kind: 'canvas',
      nodeCount: graph.nodes.length,
      edgeCount: graph.edges.length,
      evidenceCount: records.length,
      findingCount: new Set(records.map(findingKeyOf)).size,
      citableCount: records.filter((record) => record.citable).length,
      repairedCount: records.filter((record) => record?.validation?.state === 'repaired').length,
      failedCount: records.filter((record) => record?.validation?.state === 'failed').length,
      fixtureCount: records.filter((record) => record?.fixture === true || record?.provenance?.fixture === true).length,
      staleCount: records.filter((record) => record.staleAtFreeze).length,
    },
    graph,
    evidence: records,
    versions: {
      dsh: text(host.versions?.dsh) || 'unknown',
      thoughtdag: text(host.versions?.thoughtdag) || 'unknown',
      relationPlugin: text(host.versions?.relationPlugin) || 'unknown',
      validator: text(host.versions?.validator) || 'unknown',
      pipeline: text(host.versions?.pipeline) || 'unknown',
    },
    exclusions: Array.isArray(draft.exclusions) ? draft.exclusions.map(String) : [],
    redactions: Array.isArray(draft.redactions) ? draft.redactions.map(String) : [],
    capture: {
      bridgeVersion: 1,
      schemaVersion: 1,
      projectionVersion: PROJECTION_VERSION,
    },
  }
  const findings = scanSensitivePaths(body)
  if (findings.length > 0) {
    throw new SnapshotError('ABSOLUTE_PATH_LEAK', 'snapshot contains a local absolute path', findings)
  }
  const serialized = serializeBody(body)
  if (Buffer.byteLength(serialized, 'utf8') > LIMITS.bodyBytes) {
    throw new SnapshotError('PAYLOAD_TOO_LARGE', `body exceeds ${LIMITS.bodyBytes} bytes`)
  }
  return { body, serialized }
}

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (isObject(value)) {
    const entries = Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(',')}}`
  }
  return JSON.stringify(value ?? null)
}

/** Deterministic body bytes. The hash covers exactly these bytes. */
export function serializeBody(body) {
  return `${canonical(body)}\n`
}

export function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

export function bodyHash(serialized) {
  const bytes = Buffer.isBuffer(serialized) ? serialized : Buffer.from(serialized, 'utf8')
  return createHash('sha256').update(bytes).digest('hex')
}

export function buildManifest(body, hash, extra = {}) {
  return {
    schema: 'genieyumi.canvas-review-manifest/1',
    id: body.id,
    hashAlgorithm: 'sha256',
    hash,
    createdAt: body.createdAt,
    actor: body.actor,
    project: body.project,
    dataset: body.dataset,
    versions: body.versions,
    scope: body.scope,
    exclusions: body.exclusions,
    redactions: body.redactions,
    projectionVersion: PROJECTION_VERSION,
    submission: extra.submission ?? null,
    revocation: extra.revocation ?? null,
    exportedAt: extra.exportedAt ?? null,
  }
}

/** Recompute the hash from the exact stored bytes; any mismatch fails closed. */
export function verifyBody(serialized, manifest) {
  const actual = bodyHash(serialized)
  return {
    ok: manifest?.hashAlgorithm === 'sha256' && manifest?.hash === actual,
    expected: manifest?.hash ?? null,
    actual,
  }
}

export function summarizeIssues(errors, limit = 5) {
  return errors.slice(0, limit).map((item) => `${item.path || '(root)'} ${item.code}: ${item.message}`)
}
