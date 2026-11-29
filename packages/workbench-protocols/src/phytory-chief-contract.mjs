/**
 * Protocol contract for `/chief-of-staff` (long-horizon coordinator outside blocking DAG)
 * and shared `decision-brief/1` (reused by Chief of Staff, Periodic Loops, and Factory Blueprints).
 *
 * Spec #33 / Ticket #48 / Ticket #50 / ADR-0003 / ADR-0005 / ADR-0006.
 * Strictly isolated from the append-only human & hypothesis ledgers (ADR-0002).
 */
import { assertSkillInvocationAllowed, getPhytorySkillMetadata } from './phytory-skills-catalog.mjs'

function nextShortId() {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID().slice(0, 10)
  }
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`.slice(0, 10)
}

export const PHYTORY_CHIEF_API_BASE = '/thoughtdag/api/phytory-chief'
export const DECISION_BRIEF_SCHEMA_VERSION = 'decision-brief/1'

export const WORKSPACE_CHIEF_NODE_PREFIX = 'chief-of-staff:workspace:'
export const MAP_CHIEF_NODE_PREFIX = 'chief-of-staff:map:'

export const DECISION_BRIEF_SOURCES = Object.freeze([
  'chief-of-staff',
  'periodic-loop',
  'factory-blueprint',
  'brake3',
])

export const DECISION_BRIEF_STATUSES = Object.freeze([
  'info',
  'needs_decision',
  'alert',
])

export const CHIEF_AUTONOMOUS_TASK_KINDS = Object.freeze([
  'fact-research',
  'wiki-lint',
  'retro-readonly',
])

export const CHIEF_PROPOSAL_KINDS = Object.freeze([
  'after-friction',
  'retro-writeback',
  'workflow-advance',
  'schedule-loop',
  'schedule-factory',
])

/** Read-only `/retro` draft analysis triggers on errored sessions or ~1/5 completed subagent sessions. */
export const RETRO_SAMPLE_INTERVAL = 5

export function phytoryChiefBasePath(mountPrefix = '/thoughtdag') {
  const base = typeof mountPrefix === 'string' && mountPrefix.startsWith('/') && mountPrefix.length > 1
    ? mountPrefix.replace(/\/+$/, '')
    : '/thoughtdag'
  return `${base}/api/phytory-chief`
}

export function workspaceChiefNodeId(workspaceId) {
  return `${WORKSPACE_CHIEF_NODE_PREFIX}${String(workspaceId ?? '').trim()}`
}

export function mapChiefNodeId(workspaceId, effortSlug) {
  return `${MAP_CHIEF_NODE_PREFIX}${String(workspaceId ?? '').trim()}:${String(effortSlug ?? '').trim()}`
}

export function isChiefOfStaffNodeId(nodeId) {
  return typeof nodeId === 'string'
    && (nodeId.startsWith(WORKSPACE_CHIEF_NODE_PREFIX) || nodeId.startsWith(MAP_CHIEF_NODE_PREFIX))
}

/**
 * Determine whether Chief of Staff should auto-dispatch a read-only `/retro` draft analysis
 * (errored session or every 5th completed subagent session).
 */
export function shouldAutoTriggerReadonlyRetro({ sessionFailed = false, completedSubagentCount = 0 } = {}) {
  if (sessionFailed === true) return true
  return Number.isInteger(completedSubagentCount)
    && completedSubagentCount > 0
    && completedSubagentCount % RETRO_SAMPLE_INTERVAL === 0
}

/**
 * Evaluate whether a Chief of Staff action may be auto-delegated to a read-only AFK subagent
 * or must be intercepted into a compact Approval Proposal Card waiting for explicit human click.
 */
export function evaluateChiefActionPolicy(action = {}) {
  const kind = typeof action.kind === 'string' ? action.kind.trim() : ''
  const targetSkill = typeof action.targetSkill === 'string'
    ? action.targetSkill.trim().replace(/^\/+/, '')
    : ''
  const readOnly = action.readOnly === true && action.mutatesFiles !== true
  const recurring = action.recurring === true || kind === 'schedule-loop' || kind === 'schedule-factory'

  // 1. Recurring / scheduled work NEVER creates an internal Chief scheduler; route to /loop-me or /software-factory.
  if (recurring) {
    const isWriteOrBatch = !readOnly || kind === 'schedule-factory' || action.batch === true
    const routeSkill = isWriteOrBatch ? 'software-factory' : 'loop-me'
    return {
      allowedAutonomous: false,
      requiresHumanApproval: true,
      code: 'ROUTE_TO_SCHEDULER_SKILL',
      blockedReason: isWriteOrBatch
        ? '涉及写态改动或批量运行的定时流程不在主控台内建调度器，需转入 /software-factory 建模并经你确认。'
        : '重复性的只读巡检不在主控台内建调度器，需转入 /loop-me 沉淀周期循环并经你点击激活。',
      routeSuggestion: {
        targetSkill: routeSkill,
        reason: isWriteOrBatch ? '写态或批量流水线应由自动化工厂蓝图承接' : '只读周期巡检应由周期循环承接',
      },
    }
  }

  // 2. Check user-only skill red line first (e.g. /to-spec, /to-tickets, /implement-spec, /lit-review, /paper-draft).
  if (targetSkill) {
    const skillCheck = assertSkillInvocationAllowed({
      targetSkill,
      callerSkill: 'chief-of-staff',
      invokedBy: 'subagent',
    })
    if (!skillCheck.allowed) {
      const meta = getPhytorySkillMetadata(targetSkill)
      return {
        allowedAutonomous: false,
        requiresHumanApproval: true,
        code: 'USER_ONLY_SKILL_REQUIRES_APPROVAL',
        blockedReason: `/${targetSkill}（${meta?.titleZh ?? targetSkill}）属于人工触发技能，主控台严禁静默推进，请点击批准后再启动。`,
        routeSuggestion: {
          targetSkill,
          reason: meta?.description ?? '需由人工明确点击启动',
        },
      }
    }
  }

  // 3. Explicit write-state / environment improvement / retro writeback / workflow advance MUST wait for human click.
  if (
    kind === 'after-friction'
    || kind === 'retro-writeback'
    || kind === 'workflow-advance'
    || !readOnly
  ) {
    const blockedReason = kind === 'after-friction'
      ? 'After friction 环境改良会改写工作区规范或配置，必须先呈现建议卡等待你点击批准。'
      : kind === 'retro-writeback'
        ? '复盘改进项回写会修改项目文档或门禁脚本，必须经你逐项点击批准后才能落盘。'
        : '写态操作严禁静默执行，已转为待批准建议卡等待你确认。'
    return {
      allowedAutonomous: false,
      requiresHumanApproval: true,
      code: 'WRITE_ACTION_REQUIRES_APPROVAL',
      blockedReason,
      routeSuggestion: targetSkill ? { targetSkill, reason: '等待人工点击批准后推进' } : null,
    }
  }

  // 4. Only allowlisted read-only AFK tasks may auto-delegate without blocking the user.
  if (CHIEF_AUTONOMOUS_TASK_KINDS.includes(kind)) {
    return {
      allowedAutonomous: true,
      requiresHumanApproval: false,
      code: 'AUTONOMOUS_READONLY_ALLOWED',
      blockedReason: null,
      routeSuggestion: null,
    }
  }

  return {
    allowedAutonomous: false,
    requiresHumanApproval: true,
    code: 'UNRECOGNIZED_ACTION_REQUIRES_APPROVAL',
    blockedReason: '未列入只读巡检白名单的动作默认转为待批准建议卡，确保不越权执行。',
    routeSuggestion: targetSkill ? { targetSkill, reason: '等待人工确认' } : null,
  }
}

/**
 * Create a compact Brief-first Decision Brief (`decision-brief/1`).
 * Shared across Chief of Staff (#48), Periodic Loops (#50), and Factory Blueprints (#50).
 */
export function createDecisionBrief(input = {}) {
  const source = DECISION_BRIEF_SOURCES.includes(input.source) ? input.source : 'chief-of-staff'
  const status = DECISION_BRIEF_STATUSES.includes(input.status) ? input.status : 'info'
  const title = typeof input.title === 'string' && input.title.trim() ? input.title.trim() : '决策简报'
  const headline = typeof input.headline === 'string' && input.headline.trim()
    ? input.headline.trim()
    : '已完成只读核查，关键结论如下。'

  const findings = Array.isArray(input.findings)
    ? input.findings.map(item => String(item ?? '').trim()).filter(Boolean).slice(0, 10)
    : []

  const decisionsNeeded = Array.isArray(input.decisionsNeeded)
    ? input.decisionsNeeded
      .filter(d => d && typeof d === 'object' && typeof d.prompt === 'string' && d.prompt.trim())
      .map((d, idx) => ({
        id: typeof d.id === 'string' && d.id.trim() ? d.id.trim() : `dec-${idx + 1}`,
        prompt: d.prompt.trim(),
        recommended: typeof d.recommended === 'string' && d.recommended.trim() ? d.recommended.trim() : '人工复核',
        ...(Array.isArray(d.options) ? { options: d.options.map(o => String(o).trim()).filter(Boolean) } : {}),
        ...(typeof d.targetSkill === 'string' && d.targetSkill.trim() ? { targetSkill: d.targetSkill.trim() } : { targetSkill: null }),
        ...(typeof d.actionKind === 'string' && d.actionKind.trim() ? { actionKind: d.actionKind.trim() } : {}),
      }))
      .slice(0, 8)
    : []

  const pointers = Array.isArray(input.pointers)
    ? input.pointers
      .filter(p => p && typeof p === 'object' && typeof p.ref === 'string' && p.ref.trim())
      .map(p => ({
        label: typeof p.label === 'string' && p.label.trim() ? p.label.trim() : p.ref.trim(),
        ref: p.ref.trim(),
        kind: typeof p.kind === 'string' && p.kind.trim() ? p.kind.trim() : 'file',
      }))
      .slice(0, 12)
    : []

  return {
    id: typeof input.id === 'string' && input.id.trim() ? input.id.trim() : `brief-${nextShortId()}`,
    schemaVersion: DECISION_BRIEF_SCHEMA_VERSION,
    source,
    sourceId: typeof input.sourceId === 'string' && input.sourceId.trim() ? input.sourceId.trim() : null,
    title,
    status,
    headline,
    findings,
    decisionsNeeded,
    pointers,
    wikiIndexReadAt: typeof input.wikiIndexReadAt === 'string' && input.wikiIndexReadAt.trim()
      ? input.wikiIndexReadAt.trim()
      : null,
    createdAt: typeof input.createdAt === 'string' && input.createdAt.trim()
      ? input.createdAt.trim()
      : new Date().toISOString(),
  }
}

export function validateDecisionBrief(brief) {
  if (!brief || typeof brief !== 'object' || Array.isArray(brief)) {
    return { ok: false, error: '决策简报必须是对象' }
  }
  if (brief.schemaVersion !== DECISION_BRIEF_SCHEMA_VERSION) {
    return { ok: false, error: `不支持的决策简报版本：${String(brief.schemaVersion)}` }
  }
  if (!DECISION_BRIEF_SOURCES.includes(brief.source)) {
    return { ok: false, error: `无效的决策简报来源：${String(brief.source)}` }
  }
  if (!DECISION_BRIEF_STATUSES.includes(brief.status)) {
    return { ok: false, error: `无效的决策简报状态：${String(brief.status)}` }
  }
  if (typeof brief.title !== 'string' || !brief.title.trim()) {
    return { ok: false, error: '决策简报缺少标题' }
  }
  if (typeof brief.headline !== 'string' || !brief.headline.trim()) {
    return { ok: false, error: '决策简报缺少核心结论（headline）' }
  }
  return { ok: true }
}

export function formatDecisionBriefMarkdown(brief) {
  const lines = [
    `### ${brief.title}`,
    '',
    brief.headline,
    '',
  ]
  if (brief.findings.length > 0) {
    lines.push('**关键发现**：')
    for (const item of brief.findings) lines.push(`- ${item}`)
    lines.push('')
  }
  if (brief.decisionsNeeded.length > 0) {
    lines.push('**待你拍板**：')
    for (const item of brief.decisionsNeeded) {
      const skillNote = item.targetSkill ? `（推荐入口 \`/${item.targetSkill}\`）` : ''
      lines.push(`- ${item.prompt} — 建议：${item.recommended}${skillNote}`)
    }
    lines.push('')
  }
  if (brief.pointers.length > 0) {
    lines.push('**成品与上下文指针**：')
    for (const ptr of brief.pointers) {
      lines.push(`- [${ptr.kind}] ${ptr.label}: \`${ptr.ref}\``)
    }
    lines.push('')
  }
  return lines.join('\n').trim()
}

/**
 * Format a dated reverse-chronological Workspace Wiki entry with version anchors
 * (compatible with Git `git_commit` anchors and non-Git `work_item_ids` + file SHA-256 anchors).
 */
export function buildWikiDigestEntry({
  date,
  summary,
  bullets = [],
  workItemIds = [],
  gitCommit = null,
  fileAnchors = [],
  supersededBy = null,
} = {}) {
  const day = typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date.trim())
    ? date.trim()
    : new Date().toISOString().slice(0, 10)
  const heading = typeof summary === 'string' && summary.trim() ? summary.trim() : '阶段共识沉淀'
  const lines = [`## ${day} — ${heading}`, '']

  for (const item of bullets) {
    const clean = String(item ?? '').trim()
    if (clean) lines.push(`- ${clean}`)
  }

  const anchorParts = []
  if (typeof gitCommit === 'string' && gitCommit.trim()) {
    anchorParts.push(`git:\`${gitCommit.trim().slice(0, 12)}\``)
  }
  if (Array.isArray(workItemIds) && workItemIds.length > 0) {
    anchorParts.push(`work_items:${workItemIds.map(id => `\`${id}\``).join(', ')}`)
  }
  if (Array.isArray(fileAnchors) && fileAnchors.length > 0) {
    const fileList = fileAnchors
      .filter(f => f && typeof f.path === 'string' && typeof f.sha256 === 'string')
      .map(f => `\`${f.path}\`(${f.sha256.slice(0, 8)})`)
    if (fileList.length > 0) anchorParts.push(`files:${fileList.join(', ')}`)
  }
  if (anchorParts.length > 0) {
    lines.push(`- 版本锚点：${anchorParts.join(' · ')}`)
  }
  if (typeof supersededBy === 'string' && supersededBy.trim()) {
    lines.push(`- superseded_by: \`${supersededBy.trim()}\``)
  }
  lines.push('')
  return lines.join('\n')
}
