/**
 * Phytory Skills local `.phytory/` Markdown truth contract, strict three-domain
 * state machine, and deterministic blocked/frontier/attention derivation (Spec #33, ADR-0001/0002/0003).
 *
 * Isolated from the append-only human & hypothesis ledgers (ADR-0002).
 */

export const PHYTORY_WORK_SCHEMA_VERSION = 1
export const PHYTORY_WORK_API_BASE = '/thoughtdag/api/phytory'
export const PHYTORY_GITIGNORE_CONTENT = '# Phytory local runtime cache, sandbox runs, locks, and ephemeral artifacts.\nruntime/\n'

export const WORK_ITEM_KINDS = Object.freeze([
  'effort',
  'decision',
  'triage',
  'spec',
  'slice',
  'diagnostic',
])

export const PLANNING_STATES = Object.freeze(['open', 'resolved', 'out_of_scope'])
export const TRIAGE_STATES = Object.freeze([
  'needs-triage',
  'needs-info',
  'ready-for-agent',
  'ready-for-human',
  'wontfix',
])
export const SPEC_STATES = Object.freeze(['draft', 'locked', 'completed', 'superseded'])
export const EXECUTION_STATES = Object.freeze([
  'open',
  'in_progress',
  'verifying',
  'done',
  'cancelled',
])

export const ARTIFACT_CATEGORIES = Object.freeze([
  'deliveries',
  'retros',
  'wizards',
  'handoffs',
])

export const PHYTORY_TRUTH_DIRS = Object.freeze([
  'work/efforts',
  'work/specs',
  'work/triage',
  'work/diagnostics',
  'out-of-scope',
  'wiki',
  'artifacts/deliveries',
  'artifacts/retros',
  'artifacts/wizards',
  'artifacts/handoffs',
  'artifacts/packs',
  'checks',
])

export const PHYTORY_RUNTIME_DIRS = Object.freeze([
  'runtime/runs',
  'runtime/locks',
  'runtime/handoffs',
  'runtime/wizards',
  'runtime/audits',
  'runtime/writing',
])

export const WORK_ITEM_ID_RE = /^[a-z0-9][a-z0-9_-]{2,63}$/i
export const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/

const DOMAIN_BY_KIND = Object.freeze({
  effort: 'planning',
  decision: 'planning',
  triage: 'triage',
  spec: 'execution',
  slice: 'execution',
  diagnostic: 'execution',
})

const VALID_STATES_BY_KIND = Object.freeze({
  effort: new Set(PLANNING_STATES),
  decision: new Set(PLANNING_STATES),
  triage: new Set(TRIAGE_STATES),
  spec: new Set(SPEC_STATES),
  slice: new Set(EXECUTION_STATES),
  diagnostic: new Set(EXECUTION_STATES),
})

const DEFAULT_STATE_BY_KIND = Object.freeze({
  effort: 'open',
  decision: 'open',
  triage: 'needs-triage',
  spec: 'draft',
  slice: 'open',
  diagnostic: 'open',
})

const ID_PREFIX_BY_KIND = Object.freeze({
  effort: 'eff',
  decision: 'dec',
  triage: 'tri',
  spec: 'spc',
  slice: 'slc',
  diagnostic: 'dia',
})

export function phytoryWorkBasePath(mountPrefix = '/thoughtdag') {
  const base = typeof mountPrefix === 'string' && mountPrefix.startsWith('/') && mountPrefix.length > 1
    ? mountPrefix.replace(/\/+$/, '')
    : '/thoughtdag'
  return `${base}/api/phytory`
}

export function isWorkItemKind(kind) {
  return typeof kind === 'string' && Object.hasOwn(DOMAIN_BY_KIND, kind)
}

export function getWorkItemDomain(kind) {
  return isWorkItemKind(kind) ? DOMAIN_BY_KIND[kind] : null
}

export function getDefaultWorkItemState(kind) {
  return isWorkItemKind(kind) ? DEFAULT_STATE_BY_KIND[kind] : null
}

export function getValidWorkItemStates(kind) {
  return isWorkItemKind(kind) ? [...VALID_STATES_BY_KIND[kind]] : []
}

export function isValidWorkItemState(kind, state) {
  if (!isWorkItemKind(kind) || typeof state !== 'string') return false
  return VALID_STATES_BY_KIND[kind].has(state)
}

export function getIdPrefixForKind(kind) {
  return isWorkItemKind(kind) ? ID_PREFIX_BY_KIND[kind] : 'wi'
}

function fnv1aHex32(text) {
  let hash = 0x811c9dc5
  const feed = (byte) => {
    hash ^= byte
    hash = Math.imul(hash, 0x01000193)
  }
  for (let i = 0; i < text.length; i += 1) {
    const cp = text.codePointAt(i)
    if (cp > 0xffff) i += 1
    if (cp <= 0x7f) {
      feed(cp)
    } else if (cp <= 0x7ff) {
      feed(0xc0 | (cp >> 6))
      feed(0x80 | (cp & 0x3f))
    } else if (cp <= 0xffff) {
      feed(0xe0 | (cp >> 12))
      feed(0x80 | ((cp >> 6) & 0x3f))
      feed(0x80 | (cp & 0x3f))
    } else {
      feed(0xf0 | (cp >> 18))
      feed(0x80 | ((cp >> 12) & 0x3f))
      feed(0x80 | ((cp >> 6) & 0x3f))
      feed(0x80 | (cp & 0x3f))
    }
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

function sanitizeAsciiSlug(text, maxLen = 48) {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLen)
    .replace(/-+$/g, '')
}

export function slugifyWorkItemTitle(title, fallback = 'item') {
  if (typeof title !== 'string') return fallback
  const ascii = sanitizeAsciiSlug(title, 48)
  if (ascii) return ascii

  const normalized = title.normalize('NFKC').trim().replace(/\s+/g, ' ')
  if (!/[\p{L}\p{N}]/u.test(normalized)) {
    return fallback
  }

  const hash = fnv1aHex32(normalized.toLowerCase())
  const prefix = typeof fallback === 'string' ? sanitizeAsciiSlug(fallback, 48) : ''
  return prefix ? `${prefix}-${hash}` : hash
}

export function validateWorkItemFrontmatter(fm) {
  if (!fm || typeof fm !== 'object' || Array.isArray(fm)) {
    return { ok: false, error: 'Frontmatter must be a plain object' }
  }
  if (typeof fm.id !== 'string' || !WORK_ITEM_ID_RE.test(fm.id.trim())) {
    return { ok: false, error: 'Missing or invalid immutable work item id' }
  }
  if (!isWorkItemKind(fm.kind)) {
    return { ok: false, error: `Unsupported work item kind: ${String(fm.kind)}` }
  }
  if (typeof fm.title !== 'string' || !fm.title.trim()) {
    return { ok: false, error: 'Work item title must be a non-empty string' }
  }
  if (!isValidWorkItemState(fm.kind, fm.state)) {
    return {
      ok: false,
      error: `Invalid state "${String(fm.state)}" for ${fm.kind} (allowed: ${getValidWorkItemStates(fm.kind).join(', ')})`,
    }
  }
  if (fm.blocked_by !== undefined && fm.blocked_by !== null) {
    if (!Array.isArray(fm.blocked_by) || !fm.blocked_by.every(id => typeof id === 'string' && WORK_ITEM_ID_RE.test(id))) {
      return { ok: false, error: 'blocked_by must be an array of valid work item IDs' }
    }
  }
  if (fm.claimed_by !== undefined && fm.claimed_by !== null && typeof fm.claimed_by !== 'string') {
    return { ok: false, error: 'claimed_by must be a string or null' }
  }
  if (fm.extensions !== undefined && fm.extensions !== null) {
    if (typeof fm.extensions !== 'object' || Array.isArray(fm.extensions)) {
      return { ok: false, error: 'extensions must be a plain object keyed by packId' }
    }
  }
  return { ok: true }
}

/**
 * Derive directional dependency edges `{ id, from, to }` from work items' `blockedBy` lists.
 * Edge `from -> to` means `from` blocks `to` (`to` lists `from` in `blockedBy`).
 */
export function deriveDependencyEdges(workItems) {
  const list = Array.isArray(workItems) ? workItems : Object.values(workItems ?? {})
  const byId = new Map(list.map(item => [item.id, item]))
  const edges = []
  const seen = new Set()
  for (const item of list) {
    const blockers = Array.isArray(item.blockedBy) ? item.blockedBy : []
    for (const blockerId of blockers) {
      if (!byId.has(blockerId) || blockerId === item.id) continue
      const key = `${blockerId}->${item.id}`
      if (seen.has(key)) continue
      seen.add(key)
      edges.push({
        id: `dep:${blockerId}->${item.id}`,
        from: blockerId,
        to: item.id,
      })
    }
  }
  edges.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  return edges
}

/**
 * Compute real-time blocked map `{ [itemId]: blockerIds[] }` from unclosed upstream blockers.
 * Matches Spec #33 / Ticket #35 semantics: `resolved` and `done` (and `completed` for specs) unblock downstream.
 */
export function computeBlockedMap(workItems, dependencyEdges) {
  const map = Array.isArray(workItems)
    ? Object.fromEntries(workItems.map(item => [item.id, item]))
    : (workItems ?? {})
  const blockedBy = {}
  for (const edge of dependencyEdges ?? []) {
    const src = map[edge.from]
    const dst = map[edge.to]
    if (!src || !dst) continue
    const srcClosed = src.state === 'resolved'
      || src.state === 'done'
      || (src.kind === 'spec' && src.state === 'completed')
    if (!srcClosed) {
      if (!blockedBy[dst.id]) blockedBy[dst.id] = []
      if (!blockedBy[dst.id].includes(src.id)) blockedBy[dst.id].push(src.id)
    }
  }
  for (const list of Object.values(blockedBy)) {
    list.sort()
  }
  return blockedBy
}

/**
 * Compute current Frontier IDs: unblocked, unclaimed, open decisions & slices.
 */
export function computeFrontierIds(workItems, blockedBy) {
  const list = Array.isArray(workItems) ? workItems : Object.values(workItems ?? {})
  return list
    .filter(item =>
      (item.kind === 'decision' || item.kind === 'slice')
      && item.state === 'open'
      && !item.claimedBy
      && !(blockedBy?.[item.id]?.length),
    )
    .map(item => item.id)
    .sort()
}

/**
 * Compute items requiring immediate human attention.
 */
export function computeAttentionIds(workItems) {
  const list = Array.isArray(workItems) ? workItems : Object.values(workItems ?? {})
  return list
    .filter(item =>
      item.pauseReason === 'retry_fuse'
      || item.pauseReason === 'merge_conflict'
      || item.pauseReason === 'awaiting_user_skill'
      || item.pauseReason === 'unexpected_block'
      || item.brakeStage === 'brake3'
      || (item.kind === 'diagnostic' && item.state === 'open' && !item.redReproRecorded),
    )
    .map(item => item.id)
    .sort()
}

/**
 * Check if adding dependency edge `fromId -> toId` (`toId` blocked by `fromId`) would form a cycle.
 */
export function detectDependencyCycle(workItems, fromId, toId) {
  if (!fromId || !toId) return false
  if (fromId === toId) return true
  const list = Array.isArray(workItems) ? workItems : Object.values(workItems ?? {})
  // Build adjacency: blocker -> dependents
  const forward = new Map()
  for (const item of list) {
    for (const blockerId of item.blockedBy ?? []) {
      const next = forward.get(blockerId) ?? []
      next.push(item.id)
      forward.set(blockerId, next)
    }
  }
  // Adding edge fromId -> toId creates a cycle iff `fromId` is reachable from `toId`.
  const visited = new Set([toId])
  const queue = [toId]
  while (queue.length > 0) {
    const cur = queue.shift()
    for (const neighbor of forward.get(cur) ?? []) {
      if (neighbor === fromId) return true
      if (!visited.has(neighbor)) {
        visited.add(neighbor)
        queue.push(neighbor)
      }
    }
  }
  return false
}
