/**
 * Pure contract for `/to-spec` (Verification Seam confirmation & Spec locking)
 * and `/to-tickets` (Quiz slice plan validation, wide-refactor ordering,
 * two-phase DAG commit, and topological layer computation).
 *
 * Spec #33, Ticket #40; shared by host (`workbench/dsh/phytory-spec-tickets.mjs`),
 * workbench UI, and downstream Ticket #41 (`/implement` & `/implement-spec`).
 * Strictly isolated from the append-only human & hypothesis ledgers (ADR-0002).
 */
import { TRIAGE_STATES } from './phytory-work-contract.mjs'

export const SPEC_TICKETS_API_BASE = '/thoughtdag/api/phytory/spec-tickets'
export const SLICE_PATTERNS = Object.freeze(['vertical', 'expand', 'migrate', 'contract'])
export const SPEC_ENTRY_MODES = Object.freeze(['session', 'map'])
export const SLICE_PLAN_MODES = Object.freeze(['vertical', 'wide-refactor'])

const SLICE_PATTERN_SET = new Set(SLICE_PATTERNS)
const TRIAGE_LABEL_SET = new Set(TRIAGE_STATES)

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function isValidSlicePattern(value) {
  return typeof value === 'string' && SLICE_PATTERN_SET.has(value)
}

export function normalizeHandedOffSpecs(raw) {
  if (!Array.isArray(raw)) return []
  const byId = new Map()
  for (const entry of raw) {
    if (!isPlainObject(entry)) continue
    const specId = typeof (entry.specId ?? entry.spec_id) === 'string'
      ? String(entry.specId ?? entry.spec_id).trim()
      : ''
    const specSlug = typeof (entry.specSlug ?? entry.spec_slug) === 'string'
      ? String(entry.specSlug ?? entry.spec_slug).trim()
      : ''
    if (!specId && !specSlug) continue
    const key = specId || specSlug
    const title = typeof entry.title === 'string' && entry.title.trim()
      ? entry.title.trim()
      : (specSlug || specId)
    const relativePath = typeof (entry.relativePath ?? entry.relative_path) === 'string' && String(entry.relativePath ?? entry.relative_path).trim()
      ? String(entry.relativePath ?? entry.relative_path).trim()
      : (specSlug ? `.phytory/work/specs/${specSlug}/spec.md` : '')
    const state = typeof entry.state === 'string' && entry.state.trim()
      ? entry.state.trim()
      : 'draft'
    const handedOffAt = typeof (entry.handedOffAt ?? entry.handed_off_at) === 'string' && String(entry.handedOffAt ?? entry.handed_off_at).trim()
      ? String(entry.handedOffAt ?? entry.handed_off_at).trim()
      : new Date().toISOString()

    byId.set(key, {
      specId: specId || `spc-${specSlug}`,
      specSlug: specSlug || specId,
      title,
      relativePath,
      state,
      handedOffAt,
    })
  }
  return [...byId.values()]
}

/**
 * Evaluate whether a Wayfinder Exploration Map can enter `/to-spec`.
 * Default: hard-block whenever open decision tickets remain, listing all open items.
 * Unlocks only if `allowPartial === true` (user explicitly confirmed partial spec),
 * recording unresolved tickets and remaining fog items for the spec's `Out of Scope`.
 */
export function evaluateWayfinderSpecGate(readiness, { allowPartial = false } = {}) {
  const openTickets = Array.isArray(readiness?.openTickets) ? readiness.openTickets : []
  const fogItems = Array.isArray(readiness?.fogItems) ? readiness.fogItems : []

  if (openTickets.length > 0 && !allowPartial) {
    const names = openTickets.map((t) => `${t.id}「${t.title}」`).join('、')
    return {
      blocked: true,
      code: 'OPEN_DECISIONS_REMAIN',
      isPartialSpec: false,
      openTickets: openTickets.map((t) => ({
        id: t.id,
        title: t.title,
        decisionType: t.decisionType ?? 'grilling',
        claimedBy: t.claimedBy ?? null,
      })),
      fogItems: fogItems.map((f) => ({ id: f.id, text: f.text })),
      deferredOutOfScope: [],
      message: `探索地图仍有 ${openTickets.length} 张未关闭决策票（${names}），默认阻断进入 /to-spec。请先结案这些决策票，或明确确认「仅就已定子集产出局部规格」。`,
    }
  }

  const deferredOutOfScope = [
    ...openTickets.map((t) => `[${t.id}] ${t.title}（未结案决策票，待后续局部规格收口）`),
    ...fogItems
      .filter((f) => f && typeof f.text === 'string' && f.text.trim())
      .map((f) => `${f.text.trim()}（探索地图迷雾区未收口项）`),
  ]

  return {
    blocked: false,
    code: null,
    isPartialSpec: openTickets.length > 0,
    openTickets: openTickets.map((t) => ({
      id: t.id,
      title: t.title,
      decisionType: t.decisionType ?? 'grilling',
      claimedBy: t.claimedBy ?? null,
    })),
    fogItems: fogItems.map((f) => ({ id: f.id, text: f.text })),
    deferredOutOfScope,
    message: openTickets.length > 0
      ? '已按用户显式确认放行局部规格，未收口决策票与迷雾项已写入 Out of Scope。'
      : '探索地图中的决策票已全部收口，可以生成完整规格。',
  }
}

/**
 * Render lossless Markdown body for `.phytory/work/specs/<slug>/spec.md`.
 * Preserves full bodies of resolved decision tickets, associated research reports,
 * prototype decision excerpts, Verification Seam, and Out of Scope.
 */
export function buildSpecMarkdownBody({
  title,
  sourceMode = 'map',
  sourceSummary = '',
  problemStatement = '',
  resolvedDecisions = [],
  researchExcerpts = [],
  prototypeExcerpts = [],
  outOfScopeItems = [],
  deferredOutOfScope = [],
  verificationSeam = '',
  verificationNotes = '',
  isPartialSpec = false,
} = {}) {
  const sections = []
  sections.push(`# ${title || '规格'}`)
  if (sourceSummary) {
    sections.push(`> 来源：${sourceSummary}${isPartialSpec ? '（已确认局部规格子集）' : ''}`)
  } else {
    sections.push(`> 来源模式：${sourceMode === 'map' ? '探索地图 Fresh 交接' : '单会话立题直连'}${isPartialSpec ? '（局部规格）' : ''}`)
  }

  sections.push([
    '## Problem Statement',
    '',
    problemStatement?.trim() || '围绕已收口决策沉淀冻结规格，作为后续垂直切片与复核的唯一验收基准。',
  ].join('\n'))

  const decisionBlocks = []
  for (const dec of Array.isArray(resolvedDecisions) ? resolvedDecisions : []) {
    if (!dec) continue
    const header = `### [${dec.id ?? 'decision'}] ${dec.title ?? '已决项'}${dec.decisionType ? ` (${dec.decisionType})` : ''}`
    const bodyText = typeof dec.body === 'string' && dec.body.trim()
      ? dec.body.trim()
      : (typeof dec.summary === 'string' && dec.summary.trim() ? dec.summary.trim() : '（已结案）')
    decisionBlocks.push(`${header}\n\n${bodyText}`)
  }
  sections.push([
    '## Consolidated Decisions',
    '',
    decisionBlocks.length > 0 ? decisionBlocks.join('\n\n') : '- 由单会话立题直接折叠沉淀。',
  ].join('\n'))

  if (Array.isArray(researchExcerpts) && researchExcerpts.length > 0) {
    const researchBlocks = researchExcerpts.map((item) => {
      const heading = `### ${item.title || item.relativePath || '调研报告'}${item.relativePath ? ` (\`${item.relativePath}\`)` : ''}`
      const content = typeof item.content === 'string' && item.content.trim()
        ? item.content.trim()
        : '（已关联调研报告）'
      return `${heading}\n\n${content}`
    })
    sections.push(['## Research Evidence', '', researchBlocks.join('\n\n')].join('\n'))
  }

  if (Array.isArray(prototypeExcerpts) && prototypeExcerpts.length > 0) {
    const protoLines = prototypeExcerpts.map((item) => {
      if (typeof item === 'string') return `- ${item.trim()}`
      const label = item.title ? `**${item.title}**：` : ''
      const text = item.summary || item.content || ''
      const ref = item.relativePath ? `（\`${item.relativePath}\`）` : ''
      return `- ${label}${text}${ref}`
    })
    sections.push(['## Prototype Excerpts', '', protoLines.join('\n')].join('\n'))
  }

  const seamLines = [
    verificationSeam?.trim()
      ? verificationSeam.trim()
      : '待用户在锁稿前围绕最高层验证接缝完成唯一一轮确认。',
  ]
  if (verificationNotes?.trim()) {
    seamLines.push('', verificationNotes.trim())
  }
  sections.push(['## Verification Seam', '', seamLines.join('\n')].join('\n'))

  const oosCombined = []
  for (const item of Array.isArray(outOfScopeItems) ? outOfScopeItems : []) {
    const text = typeof item === 'string' ? item.trim() : (typeof item?.text === 'string' ? item.text.trim() : '')
    if (text && !oosCombined.includes(text)) oosCombined.push(text)
  }
  for (const item of Array.isArray(deferredOutOfScope) ? deferredOutOfScope : []) {
    const text = typeof item === 'string' ? item.trim() : ''
    if (text && !oosCombined.includes(text)) oosCombined.push(text)
  }
  sections.push([
    '## Out of Scope',
    '',
    oosCombined.length > 0 ? oosCombined.map((line) => `- ${line}`).join('\n') : '- 暂无额外排除范围。',
  ].join('\n'))

  return `${sections.join('\n\n').trimEnd()}\n`
}

/**
 * Update (or append) the `## Verification Seam` section in an existing `spec.md` body
 * without losing any other sections.
 */
export function updateSpecVerificationSeamSection(body, verificationSeam, verificationNotes = '') {
  const normalized = String(body ?? '').replace(/\r\n/g, '\n')
  const lines = normalized.split('\n')
  const headingRe = /^##\s+Verification Seam\s*$/i
  let startIdx = -1
  for (let i = 0; i < lines.length; i += 1) {
    if (headingRe.test(lines[i].trim())) {
      startIdx = i
      break
    }
  }
  const replacementLines = [
    '## Verification Seam',
    '',
    verificationSeam.trim(),
    ...(verificationNotes && verificationNotes.trim() ? ['', verificationNotes.trim()] : []),
  ]
  if (startIdx >= 0) {
    let endIdx = lines.length
    for (let i = startIdx + 1; i < lines.length; i += 1) {
      if (/^##\s+/.test(lines[i].trim())) {
        endIdx = i
        break
      }
    }
    const before = lines.slice(0, startIdx)
    const after = lines.slice(endIdx)
    const prefix = before.length > 0 && before[before.length - 1].trim() !== '' ? [''] : []
    const suffix = after.length > 0 ? [''] : []
    return `${[...before, ...prefix, ...replacementLines, ...suffix, ...after].join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`
  }
  const trimmed = normalized.trimEnd()
  return `${trimmed ? `${trimmed}\n\n` : ''}${replacementLines.join('\n')}\n`
}

function hasForbiddenTriageTag(slice) {
  if (typeof slice?.state === 'string' && TRIAGE_LABEL_SET.has(slice.state.trim())) {
    return slice.state.trim()
  }
  if (typeof slice?.triageCategory === 'string' && slice.triageCategory.trim()) {
    return slice.triageCategory.trim()
  }
  if (typeof slice?.triage_category === 'string' && slice.triage_category.trim()) {
    return slice.triage_category.trim()
  }
  const labels = Array.isArray(slice?.labels) ? slice.labels : []
  for (const label of labels) {
    if (typeof label === 'string' && TRIAGE_LABEL_SET.has(label.trim())) {
      return label.trim()
    }
  }
  return null
}

/**
 * Validate a numbered `/to-tickets` slice draft plan:
 * - Non-empty slices with unique `draftKey`, non-empty `title` & `delivery`
 * - Strict `slicePattern` (`vertical` | `expand` | `migrate` | `contract`)
 * - Zero triage labels allowed on execution slices
 * - Cycle detection + deterministic Kahn topological sort + longest-path left-to-right layers
 * - In `wide-refactor` mode: validates `expand -> migrate -> contract` phase order
 */
export function validateSliceDraftPlan(rawSlices, { planMode = 'vertical' } = {}) {
  if (!Array.isArray(rawSlices) || rawSlices.length === 0) {
    return {
      ok: false,
      code: 'EMPTY_SLICE_PLAN',
      error: '切片草案至少需要包含 1 张执行切片。',
    }
  }

  const normalized = []
  const byKey = new Map()

  for (let i = 0; i < rawSlices.length; i += 1) {
    const raw = rawSlices[i]
    if (!isPlainObject(raw)) {
      return { ok: false, code: 'INVALID_SLICE_ITEM', error: `第 ${i + 1} 张切片草案格式不合法。` }
    }
    const triageHit = hasForbiddenTriageTag(raw)
    if (triageHit) {
      return {
        ok: false,
        code: 'TRIAGE_LABEL_FORBIDDEN',
        error: `执行切片严禁携带接诊标签（检测到「${triageHit}」），所有切片必须处于执行域 open 状态。`,
      }
    }
    const draftKey = typeof raw.draftKey === 'string' && raw.draftKey.trim()
      ? raw.draftKey.trim()
      : `slice-${i + 1}`
    if (byKey.has(draftKey)) {
      return { ok: false, code: 'DUPLICATE_DRAFT_KEY', error: `切片草案存在重复编号键：${draftKey}` }
    }
    const title = typeof raw.title === 'string' ? raw.title.trim() : ''
    if (!title) {
      return { ok: false, code: 'MISSING_SLICE_TITLE', error: `切片 ${draftKey} 缺少标题。` }
    }
    const delivery = typeof raw.delivery === 'string' ? raw.delivery.trim() : ''
    if (!delivery) {
      return { ok: false, code: 'MISSING_SLICE_DELIVERY', error: `切片「${title}」缺少端到端交付说明。` }
    }
    const slicePattern = raw.slicePattern ?? raw.slice_pattern ?? 'vertical'
    if (!isValidSlicePattern(slicePattern)) {
      return {
        ok: false,
        code: 'INVALID_SLICE_PATTERN',
        error: `切片「${title}」的切分模式 "${String(slicePattern)}" 不合法（仅支持 vertical、expand、migrate、contract）。`,
      }
    }
    if (planMode === 'vertical' && slicePattern !== 'vertical') {
      return {
        ok: false,
        code: 'INVALID_SLICE_PATTERN',
        error: `常规垂直切片模式要求所有切片使用 vertical，但「${title}」使用了 ${slicePattern}；如需宽重构请切换至 expand → migrate → contract 模式。`,
      }
    }
    const blockedByDraftKeys = Array.isArray(raw.blockedByDraftKeys ?? raw.blocked_by_draft_keys)
      ? [...new Set((raw.blockedByDraftKeys ?? raw.blocked_by_draft_keys).map((v) => String(v).trim()).filter(Boolean))]
      : []

    const item = {
      draftKey,
      title,
      delivery,
      slicePattern,
      blockedByDraftKeys,
      requireHumanGate: Boolean(raw.requireHumanGate ?? raw.require_human_gate),
      acceptanceCriteria: Array.isArray(raw.acceptanceCriteria)
        ? raw.acceptanceCriteria.map((v) => String(v).trim()).filter(Boolean)
        : [],
      body: typeof raw.body === 'string' ? raw.body : '',
      originalIndex: i,
    }
    byKey.set(draftKey, item)
    normalized.push(item)
  }

  // Validate references & detect self-loops
  for (const item of normalized) {
    for (const blockerKey of item.blockedByDraftKeys) {
      if (blockerKey === item.draftKey) {
        return {
          ok: false,
          code: 'DEPENDENCY_CYCLE',
          error: `切片「${item.title}」不能阻塞自身（${item.draftKey} → ${item.draftKey}）。`,
          cycleKeys: [item.draftKey],
        }
      }
      if (!byKey.has(blockerKey)) {
        return {
          ok: false,
          code: 'UNKNOWN_BLOCKER_KEY',
          error: `切片「${item.title}」引用了不存在的前置阻塞编号：${blockerKey}`,
        }
      }
    }
  }

  // Kahn's topological sort + longest-path left-to-right layer computation
  const inDegree = new Map()
  const dependents = new Map()
  for (const item of normalized) {
    inDegree.set(item.draftKey, item.blockedByDraftKeys.length)
    dependents.set(item.draftKey, [])
  }
  for (const item of normalized) {
    for (const blockerKey of item.blockedByDraftKeys) {
      dependents.get(blockerKey).push(item.draftKey)
    }
  }

  const ready = normalized
    .filter((item) => inDegree.get(item.draftKey) === 0)
    .sort((a, b) => a.originalIndex - b.originalIndex)
  const orderedKeys = []
  const layerByDraftKey = {}

  while (ready.length > 0) {
    const current = ready.shift()
    orderedKeys.push(current.draftKey)
    const layer = current.blockedByDraftKeys.length === 0
      ? 0
      : Math.max(...current.blockedByDraftKeys.map((k) => layerByDraftKey[k] ?? 0)) + 1
    layerByDraftKey[current.draftKey] = layer

    const nextKeys = dependents.get(current.draftKey) ?? []
    for (const depKey of nextKeys) {
      const remaining = (inDegree.get(depKey) ?? 1) - 1
      inDegree.set(depKey, remaining)
      if (remaining === 0) {
        ready.push(byKey.get(depKey))
        ready.sort((a, b) => a.originalIndex - b.originalIndex)
      }
    }
  }

  if (orderedKeys.length !== normalized.length) {
    const cycleKeys = normalized
      .filter((item) => !orderedKeys.includes(item.draftKey))
      .map((item) => item.draftKey)
    return {
      ok: false,
      code: 'DEPENDENCY_CYCLE',
      error: `切片阻塞关系存在循环依赖（涉及：${cycleKeys.join('、')}），已拒绝生成任务图。`,
      cycleKeys,
    }
  }

  const orderedSlices = orderedKeys.map((key, idx) => ({
    ...byKey.get(key),
    number: idx + 1,
    layer: layerByDraftKey[key],
  }))

  // Wide-refactor `expand -> migrate -> contract` phase order check
  if (planMode === 'wide-refactor') {
    const expands = orderedSlices.filter((s) => s.slicePattern === 'expand')
    const migrates = orderedSlices.filter((s) => s.slicePattern === 'migrate')
    const contracts = orderedSlices.filter((s) => s.slicePattern === 'contract')
    if (expands.length === 0 || migrates.length === 0 || contracts.length === 0) {
      return {
        ok: false,
        code: 'INVALID_WIDE_REFACTOR_ORDER',
        error: '宽重构模式必须至少包含 expand、migrate、contract 三个阶段的切片。',
      }
    }
    const maxExpandLayer = Math.max(...expands.map((s) => s.layer))
    const minMigrateLayer = Math.min(...migrates.map((s) => s.layer))
    const maxMigrateLayer = Math.max(...migrates.map((s) => s.layer))
    const minContractLayer = Math.min(...contracts.map((s) => s.layer))
    if (minMigrateLayer <= maxExpandLayer || minContractLayer <= maxMigrateLayer) {
      return {
        ok: false,
        code: 'INVALID_WIDE_REFACTOR_ORDER',
        error: '宽重构切片必须满足 expand → 并行 migrate → contract 的阻塞先后顺序（migrate 需阻塞于 expand，contract 需阻塞于全部 migrate）。',
      }
    }
  }

  return {
    ok: true,
    planMode,
    orderedSlices,
    layerByDraftKey,
    maxLayer: Math.max(0, ...Object.values(layerByDraftKey)),
  }
}

/**
 * Pure topological layer computation over persisted slice work items (`{ id, blockedBy }`).
 */
export function computeSliceTopologicalLayers(items) {
  const list = Array.isArray(items) ? items : []
  const byId = new Map(list.map((item) => [item.id, item]))
  const inDegree = new Map()
  const dependents = new Map()

  for (const item of list) {
    const localBlockers = (Array.isArray(item.blockedBy) ? item.blockedBy : []).filter(
      (b) => b !== item.id && byId.has(b),
    )
    inDegree.set(item.id, localBlockers.length)
    dependents.set(item.id, [])
  }
  for (const item of list) {
    const localBlockers = (Array.isArray(item.blockedBy) ? item.blockedBy : []).filter(
      (b) => b !== item.id && byId.has(b),
    )
    for (const blockerId of localBlockers) {
      dependents.get(blockerId).push(item.id)
    }
  }

  const sortStable = (a, b) => {
    const pa = a.relativePath ?? a.id
    const pb = b.relativePath ?? b.id
    return pa.localeCompare(pb)
  }

  const ready = list.filter((item) => inDegree.get(item.id) === 0).sort(sortStable)
  const orderedIds = []
  const layerById = {}

  while (ready.length > 0) {
    const current = ready.shift()
    orderedIds.push(current.id)
    const localBlockers = (Array.isArray(current.blockedBy) ? current.blockedBy : []).filter(
      (b) => b !== current.id && byId.has(b),
    )
    layerById[current.id] = localBlockers.length === 0
      ? 0
      : Math.max(...localBlockers.map((b) => layerById[b] ?? 0)) + 1

    for (const nextId of dependents.get(current.id) ?? []) {
      const rem = (inDegree.get(nextId) ?? 1) - 1
      inDegree.set(nextId, rem)
      if (rem === 0) {
        ready.push(byId.get(nextId))
        ready.sort(sortStable)
      }
    }
  }

  const hasCycle = orderedIds.length !== list.length
  const maxLayer = orderedIds.length > 0 ? Math.max(...Object.values(layerById)) : 0
  return {
    hasCycle,
    orderedIds,
    layerById,
    maxLayer,
  }
}

const SLICE_PATTERN_NOTES = Object.freeze({
  vertical: '常规端到端垂直切片（`slice_pattern: vertical`），合入后可直接验收闭环。',
  expand: '宽重构第 1 阶段（`slice_pattern: expand`）：先扩展兼容契约并确保既有调用方零回归。',
  migrate: '宽重构第 2 阶段（`slice_pattern: migrate`）：在 expand 完成后可与其他 migrate 批次并行迁移调用方。',
  contract: '宽重构第 3 阶段（`slice_pattern: contract`）：在全部 migrate 结案后安全移除旧兼容层。',
})

/**
 * Render clean Markdown body for an execution slice file under
 * `.phytory/work/specs/<feature-slug>/issues/01-<slug>.md`.
 */
export function buildSliceMarkdownBody(sliceDraft, { specId, specSlug, specTitle, verificationSeam } = {}) {
  const pattern = isValidSlicePattern(sliceDraft?.slicePattern) ? sliceDraft.slicePattern : 'vertical'
  const lines = [
    `# ${sliceDraft?.title || '执行切片'}`,
    '',
    '## Parent Spec',
    '',
    `- 规格：\`${specId || specSlug || 'spec'}\` — ${specTitle || specSlug || ''}`,
    `- 切分模式：${SLICE_PATTERN_NOTES[pattern]}`,
    '',
    '## What to build',
    '',
    sliceDraft?.delivery?.trim() || sliceDraft?.body?.trim() || '完成该切片对应的端到端交付并通过验证接缝。',
  ]

  if (sliceDraft?.body?.trim() && sliceDraft.body.trim() !== sliceDraft.delivery?.trim()) {
    lines.push('', sliceDraft.body.trim())
  }

  lines.push('', '## Verification & Acceptance Criteria', '')
  if (verificationSeam?.trim()) {
    lines.push(`- 规格验证接缝：${verificationSeam.trim()}`)
  }
  const criteria = Array.isArray(sliceDraft?.acceptanceCriteria) && sliceDraft.acceptanceCriteria.length > 0
    ? sliceDraft.acceptanceCriteria
    : [
      '围绕规格验证接缝完成端到端行为验收',
      '通过三道刹车中的确定性门禁并保持现有测试全绿',
    ]
  for (const item of criteria) {
    lines.push(`- [ ] ${item}`)
  }

  return `${lines.join('\n').trimEnd()}\n`
}
