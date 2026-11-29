/**
 * Wayfinder Exploration Map & Decision Ticket routing contract (Spec #33, Ticket #39;
 * shared with downstream Ticket #40 `/to-spec`).
 *
 * Enforces the 4-type decision ticket execution split:
 *   - `grilling`, `prototype`, and HITL `task`: strictly 1 ticket per Fresh top-level session,
 *     immediate `claimed_by` persistence, never silently delegated to subagents.
 *   - `research` and AFK `task`: dispatched concurrently via host subagent queue coordinator
 *     as Fresh-Window subagents, writing `.phytory/work/efforts/<slug>/research/<name>.md`,
 *     resolving the ticket, and appending to `map.md` `Decisions so far`.
 */

export const WAYFINDER_API_BASE = '/thoughtdag/api/phytory/wayfinder'
export const DECISION_TYPES = Object.freeze(['grilling', 'research', 'prototype', 'task'])
export const DECISION_EXECUTION_MODES = Object.freeze(['hitl', 'afk'])
export const MAX_NON_RESEARCH_TICKETS_PER_SESSION = 1

const DECISION_TYPE_SET = new Set(DECISION_TYPES)
const EXECUTION_MODE_SET = new Set(DECISION_EXECUTION_MODES)

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function isValidDecisionType(value) {
  return typeof value === 'string' && DECISION_TYPE_SET.has(value)
}

export function isValidDecisionExecutionMode(value) {
  return typeof value === 'string' && EXECUTION_MODE_SET.has(value)
}

export function defaultExecutionModeForDecisionType(decisionType) {
  if (decisionType === 'research') return 'afk'
  return 'hitl'
}

export function resolveDecisionExecutionMode(decisionType, explicitMode) {
  if (decisionType === 'grilling' || decisionType === 'prototype') {
    return 'hitl'
  }
  if (decisionType === 'research') {
    return 'afk'
  }
  if (isValidDecisionExecutionMode(explicitMode)) {
    return explicitMode
  }
  return 'hitl'
}

/**
 * `research` and AFK `task` tickets are eligible for concurrent Fresh-Window subagent dispatch.
 */
export function canDispatchDecisionViaSubagent(decisionType, explicitMode) {
  if (!isValidDecisionType(decisionType)) return false
  if (decisionType === 'research') return true
  if (decisionType === 'task') {
    return resolveDecisionExecutionMode('task', explicitMode) === 'afk'
  }
  return false
}

/**
 * `grilling`, `prototype`, and HITL `task` tickets require a dedicated Fresh top-level session.
 */
export function requiresFreshTopLevelSession(decisionType, explicitMode) {
  if (!isValidDecisionType(decisionType)) return true
  return !canDispatchDecisionViaSubagent(decisionType, explicitMode)
}

export function normalizeDecisionsSoFar(raw) {
  if (!Array.isArray(raw)) return []
  const out = []
  const seen = new Set()
  for (const item of raw) {
    if (!isPlainObject(item)) continue
    const workItemId = typeof item.workItemId === 'string' && item.workItemId.trim()
      ? item.workItemId.trim()
      : (typeof item.work_item_id === 'string' && item.work_item_id.trim() ? item.work_item_id.trim() : '')
    const title = typeof item.title === 'string' ? item.title.trim() : ''
    if (!workItemId && !title) continue
    const dedupeKey = workItemId || title
    if (seen.has(dedupeKey)) continue
    seen.add(dedupeKey)
    const decisionType = isValidDecisionType(item.decisionType ?? item.decision_type)
      ? (item.decisionType ?? item.decision_type)
      : 'grilling'
    const researchPath = typeof (item.researchPath ?? item.research_path) === 'string' && String(item.researchPath ?? item.research_path).trim()
      ? String(item.researchPath ?? item.research_path).trim()
      : null
    out.push({
      workItemId: workItemId || `dec-${out.length + 1}`,
      title: title || workItemId,
      decisionType,
      summary: typeof item.summary === 'string' ? item.summary.trim() : '',
      ...(researchPath ? { researchPath } : {}),
      resolvedAt: typeof (item.resolvedAt ?? item.resolved_at) === 'string'
        ? String(item.resolvedAt ?? item.resolved_at).trim()
        : new Date().toISOString(),
    })
  }
  return out
}

function replaceOrAppendH2Section(markdown, headingTitle, bulletLines) {
  const lines = String(markdown ?? '').replace(/\r\n/g, '\n').split('\n')
  const headingPattern = new RegExp(`^##\\s+${headingTitle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'i')
  let startIdx = -1
  for (let i = 0; i < lines.length; i += 1) {
    if (headingPattern.test(lines[i].trim())) {
      startIdx = i
      break
    }
  }

  const sectionBlock = [
    `## ${headingTitle}`,
    '',
    ...(bulletLines.length > 0 ? bulletLines : ['- （暂无）']),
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
    return [...before, ...prefix, ...sectionBlock, ...suffix, ...after].join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()
  }

  const trimmed = String(markdown ?? '').trimEnd()
  if (!trimmed) return sectionBlock.join('\n')
  return `${trimmed}\n\n${sectionBlock.join('\n')}`
}

/**
 * Keep `map.md` human-readable Markdown sections (`Decisions so far`, `Not yet specified`, `Out of scope`)
 * synchronized with structured frontmatter without clobbering custom intro paragraphs.
 */
export function syncWayfinderMapBodySections(body, { destination, decisionsSoFar = [], fogItems = [], outOfScopeItems = [] } = {}) {
  let next = String(body ?? '').replace(/\r\n/g, '\n')
  if (!next.trim() && destination) {
    next = `# 探索地图\n\n**Destination**: ${destination}`
  }

  const decisionLines = normalizeDecisionsSoFar(decisionsSoFar).map(entry => {
    const pointer = entry.researchPath ? `（调研报告：\`${entry.researchPath}\`）` : ''
    const summaryPart = entry.summary ? ` — ${entry.summary}` : ''
    return `- [${entry.workItemId}] (${entry.decisionType}) **${entry.title}**${summaryPart}${pointer}`
  })
  const fogLines = (fogItems ?? [])
    .filter(item => item && typeof item.text === 'string' && item.text.trim())
    .map(item => `- ${item.text.trim()}`)
  const oosLines = (outOfScopeItems ?? [])
    .filter(item => item && typeof item.text === 'string' && item.text.trim())
    .map(item => `- ${item.text.trim()}`)

  next = replaceOrAppendH2Section(next, 'Decisions so far', decisionLines)
  next = replaceOrAppendH2Section(next, 'Not yet specified', fogLines)
  next = replaceOrAppendH2Section(next, 'Out of scope', oosLines)
  return `${next.trimEnd()}\n`
}
